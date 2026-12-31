// What every Solana launchpad shares. There's no contract of ours there. Each coin's fees go to its own Squads vault, where every
// only this server can start a withdrawal. The store holds which GitHub account owns which coin; a note in
// each launch transaction says the same, so the list can be rebuilt.
import { createHmac } from "node:crypto";
import * as squads from "@sqds/multisig";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
  type AccountInfo,
} from "@solana/web3.js";
import { absorb, add, blank, due, held, ownerShare, reconcile, taken, type Book, type Bounty, type Person } from "./book.ts";
import type { Coin, Fund, LaunchOrder, Pad, Payout } from "./chain.ts";
import { brief } from "./log.ts";
import { PADS, type PadId } from "./pads.ts";
import type { Store } from "./store.ts";

const DAY = 86_400;
const CHANGE_DELAY = 3 * DAY;
/** Seconds a new coin's vault holds each withdrawal, so the admin can cancel it. The admin can change it per vault. */
const WAIT = 0;
/** An empty Solana account can't receive less than this, so each vault starts with it and always keeps it. */
export const RESERVE = 890_880n;
/** A launch costs about 0.005 SOL. Above this, stop instead of spending quietly. */
const MAX_LAUNCH_COST = 20_000_000;
/** An issue GitHub hasn't shown us for this long gives its bounty back. */
const LOST = 7 * DAY;
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const { Permission, Permissions } = squads.types;

type Row = { accountId: string; repo: string; name: string; symbol: string; at: number; mint: string; multisig: string; description?: string } & Notes;
/** What our own launchpad also writes down: the settings a coin started with, and what holds its locked trading money once it has moved. */
export type Notes = { config?: string; position?: string };
type Wallet = { current: string | null; pending: string | null; readyAt: number };
type Live = { repoId: string; row: Row; multisig: PublicKey; vault: PublicKey; nextIndex: bigint; timeLock: number; book: Book;
  /** What the vault could pay out now, beyond the SOL it always keeps. */
  inVault: bigint;
  /** When a withdrawal that is on its way can be sent. */
  readyAt: number } & Earned;
/** What a launchpad's own accounts say about a coin. */
export type Earned = {
  /** Market value of the whole supply, in SOL. */
  cap: number;
  /** Fees the launchpad still holds that can be brought into the vault at any time, and how. */
  owed: bigint; bring: () => TransactionInstruction[];
  /** The part of bringing them that only the vault may do. Runs after `bring`. `deposit` is what a token account costs now. */
  sign?: (deposit: number) => TransactionInstruction[];
  /** Looks up what a coin's notes still miss. */
  missing?: () => Promise<Notes | null>;
};
export type At = { payer: PublicKey; vault: PublicKey; mint: PublicKey; notes: Notes };
export type SolanaOptions = { admin: PublicKey; treasury: PublicKey; dailyLimit: number; wait?: number };

const now = () => Math.floor(Date.now() / 1000);
const key = (s: string) => new PublicKey(s);
export { ownerShare };

/** Tries each address in turn. */
export function solanaRpc(urls: string): Connection {
  const list = urls.split(",").map((u) => u.trim()).filter(Boolean);
  if (!list.length) throw new Error("no Solana RPC address");
  const tryAll = async (_: unknown, init?: RequestInit) => {
    let last: unknown;
    for (const url of list) {
      try {
        const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
        if (r.ok) return r;
        await r.body?.cancel();
        last = new Error(`a Solana node answered ${r.status}`);
      } catch (e) { last = new Error(`a Solana node can't be reached: ${(e as Error).name}`); } // the address may hold a key
    }
    throw last;
  };
  return new Connection(list[0]!, { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: tryAll as any });
}

export abstract class SolanaPad implements Pad {
  abstract readonly id: PadId;
  /** Goes into the seed of each coin's keys. It must never change. */
  protected abstract readonly label: string;
  /** The instructions that start a coin. Runs before anything is recorded or sent. */
  protected abstract opening(i: LaunchOrder, at: At): Promise<TransactionInstruction[]>;
  /** What to write down about a new coin. */
  protected notes(): Notes { return {}; }
  /** The launchpad's accounts to read for a coin, and what they say. */
  protected abstract watched(mint: PublicKey, vault: PublicKey, notes: Notes): PublicKey[];
  protected abstract earned(accounts: (AccountInfo<Buffer> | null)[], at: At): Earned;

  protected rpc: Connection;
  private bot: Keypair;
  private o: Required<SolanaOptions>;
  private store: Store;
  private cache: { at: number; coins: Promise<Coin[]> } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(rpc: Connection, bot: Keypair, store: Store, o: SolanaOptions) {
    this.rpc = rpc; this.bot = bot; this.store = store;
    this.o = { ...o, wait: o.wait ?? WAIT };
  }

  // ---------------------------------------------------------------- what the store holds. Written only inside `inTurn`.
  private rows = async (): Promise<Record<string, Row>> => JSON.parse((await this.store.read(`${this.id}:coins`)) ?? "{}");
  private wallets = async (): Promise<Record<string, Wallet>> => JSON.parse((await this.store.read(`${this.id}:wallets`)) ?? "{}");

  private books = async (): Promise<Record<string, Book>> => JSON.parse((await this.store.read(`${this.id}:books`)) ?? "{}");
  private async save(repoId: string, book: Book) {
    await this.store.write(`${this.id}:books`, JSON.stringify({ ...(await this.books()), [repoId]: book }));
  }

  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const release = await this.store.lock("wallet:solana", 330_000, 60_000);
      if (!release) throw new Error("the wallet is busy");
      try { return await job(); } finally { this.cache = null; await release(); }
    };
    const run = this.queue.then(locked, locked);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Both of a repo's keys come from the bot's key, so a launch that is repeated after a crash can't make a second coin. */
  private derive = (what: "mint" | "vault", repoId: number) =>
    Keypair.fromSeed(createHmac("sha256", this.bot.secretKey.slice(0, 32)).update(`${this.label} ${what} ${repoId}`).digest());

  // ---------------------------------------------------------------- Solana
  private async accounts(keys: PublicKey[], minContextSlot?: number): Promise<(AccountInfo<Buffer> | null)[]> {
    const parts = Array.from({ length: Math.ceil(keys.length / 100) }, (_, i) => keys.slice(i * 100, i * 100 + 100));
    return (await Promise.all(parts.map((p) => this.rpc.getMultipleAccountsInfo(p, { commitment: "confirmed", ...(minContextSlot ? { minContextSlot } : {}) })))).flat();
  }

  private async send(instructions: TransactionInstruction[], signers: Keypair[], units: number, maxCost?: number): Promise<number> {
    const { blockhash, lastValidBlockHeight } = await this.rpc.getLatestBlockhash();
    const tx = new VersionedTransaction(new TransactionMessage({
      payerKey: this.bot.publicKey, recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...instructions],
    }).compileToV0Message());
    tx.sign([this.bot, ...signers]);
    if (maxCost !== undefined) {
      const [before, { value: s }] = await Promise.all([
        this.rpc.getBalance(this.bot.publicKey),
        this.rpc.simulateTransaction(tx, { accounts: { encoding: "base64", addresses: [this.bot.publicKey.toBase58()] } }),
      ]);
      if (s.err) throw new Error(`the launch would fail: ${JSON.stringify(s.err)} ${s.logs?.slice(-3).join(" | ") ?? ""}`);
      const cost = before - (s.accounts?.[0]?.lamports ?? 0);
      if (cost > maxCost) throw new Error(`a ${PADS[this.id].name} launch now costs ${cost / 1e9} SOL`);
    }
    const raw = tx.serialize();
    const signature = await this.rpc.sendRawTransaction(raw);
    for (let n = 0; ; n++) {
      await new Promise((r) => setTimeout(r, 1_000));
      const s = (await this.rpc.getSignatureStatuses([signature])).value[0];
      if (s?.err) throw new Error(`transaction ${signature} failed`);
      if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return s.slot ?? 0;
      if (n % 3 === 2) {
        if ((await this.rpc.getBlockHeight()) > lastValidBlockHeight) throw new Error(`transaction ${signature} expired`);
        await this.rpc.sendRawTransaction(raw, { skipPreflight: true }).catch(() => {}); // nodes may drop it
      }
    }
  }

  /** Coins that exist on Solana, with what's in their vaults and who it belongs to. */
  private async live(only?: string): Promise<Live[]> {
    const [all, books] = await Promise.all([this.rows(), this.books()]);
    const at = Object.entries(all).filter(([id]) => !only || id === only).map(([repoId, row]) => {
      const mint = key(row.mint), multisigPda = key(row.multisig), book = books[repoId] ?? blank();
      const vault = squads.getVaultPda({ multisigPda, index: 0 })[0];
      // read together with the balance: a withdrawal must never look sent in one and unsent in the other
      const proposal = squads.getProposalPda({ multisigPda, transactionIndex: BigInt(book.paying?.index ?? 0) })[0];
      return { repoId, row, book, mint, multisigPda, vault, notes: row, payer: this.bot.publicKey, keys: [mint, vault, multisigPda, proposal, ...this.watched(mint, vault, row)] };
    });
    const got = await this.accounts(at.flatMap((a) => a.keys), only && at[0] ? at[0].book.slot : undefined);
    let from = 0;
    return at.flatMap((a): Live[] => {
      const [mint, vault, ms, proposal, ...theirs] = got.slice(from, from += a.keys.length);
      if (!mint || !ms) return [];
      const m = squads.accounts.Multisig.fromAccountInfo(ms)[0], index = BigInt(m.transactionIndex.toString());
      const status = proposal && squads.accounts.Proposal.fromAccountInfo(proposal)[0].status, t = squads.types;
      const state = !status ? "none" : t.isProposalStatusApproved(status) ? "approved" : t.isProposalStatusExecuted(status) ? "executed" : "stopped";
      const inVault = BigInt(vault?.lamports ?? 0) - RESERVE;
      return [{
        repoId: a.repoId, row: a.row, multisig: a.multisigPda, vault: a.vault, nextIndex: index + 1n, timeLock: m.timeLock, ...this.earned(theirs, a),
        inVault: inVault > 0n ? inVault : 0n, book: reconcile(a.book, index, state, now()),
        readyAt: status && t.isProposalStatusApproved(status) ? Number(status.timestamp) + m.timeLock : now(),
      }];
    });
  }

  /** One coin, for a change to its book. Waits for a node that has seen our last transaction. */
  private async one(repoId: string): Promise<Live> {
    for (let n = 0; ; n++) {
      try {
        const [c] = await this.live(repoId);
        if (!c) throw new Error("no such coin");
        return c;
      } catch (e) {
        if (n >= 8 || !/minimum context slot/i.test(String((e as Error).message))) throw e;
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }
  }
  /** Brings what the launchpad holds into the vault. If this stops halfway, the fees are still where they were. */
  private async gather(c: Live): Promise<number> {
    const signed = c.sign?.(await this.rpc.getMinimumBalanceForRentExemption(165)) ?? [];
    if (!signed.length) return this.send(c.bring(), [], 400_000);
    if (c.timeLock) throw new Error("this vault has a wait, so it can't fetch its fees");
    // tried out first, because each withdrawal that is started but can't finish costs a deposit
    const { value } = await this.rpc.simulateTransaction(new VersionedTransaction(new TransactionMessage({
      payerKey: this.bot.publicKey, recentBlockhash: (await this.rpc.getLatestBlockhash()).blockhash, instructions: [...c.bring(), ...signed],
    }).compileToV0Message()), { sigVerify: false });
    if (value.err) throw new Error(`fetching fees would fail: ${JSON.stringify(value.err)} ${value.logs?.slice(-3).join(" | ") ?? ""}`);
    await this.propose(c, signed, c.bring());
    return this.finish(c.multisig, c.nextIndex);
  }
  /** One coin with all its fees brought into the vault and written in its book. The caller saves the book. */
  private async counted(repoId: string): Promise<Live> {
    let c = await this.one(repoId);
    // twice, because a coin that has moved can have fees in both places, and one transaction can't hold both
    for (let n = 0; n < 2 && c.owed; n++) {
      await this.save(repoId, { ...c.book, slot: await this.gather(c) || c.book.slot });
      c = await this.one(repoId);
    }
    absorb(c.book, c.row.accountId, c.inVault);
    return c;
  }
  private dueOf = (c: Live) => due(c.book, c.row.accountId, c.inVault - taken(c.book) + c.owed);

  // ---------------------------------------------------------------- the same questions every launchpad answers
  private async readCoins(): Promise<Coin[]> {
    return (await this.live()).map((c): Coin => {
      const { book } = c, p = book.paying, owed = this.dueOf(c);
      return {
        pad: this.id, repoId: c.repoId, accountId: c.row.accountId, repo: c.row.repo, token: c.row.mint, launchedAt: c.row.at,
        name: c.row.name, symbol: c.row.symbol, fees: owed[c.row.accountId] ?? "0", cap: c.cap, due: owed,
        uncollected: String(Object.values(owed).reduce((a, x) => a + BigInt(x), held(book))),
        ...(book.split.length ? { split: book.split } : {}),
        ...(held(book) ? { bounties: Object.entries(book.bounties).filter(([, b]) => !b.to).map(([issue, b]) => ({ issue: Number(issue), amount: b.amount })) } : {}),
        ...(p ? { waiting: { who: p.who, amount: p.amount, to: p.to, readyAt: c.readyAt, multisig: c.row.multisig, index: p.index } } : {}),
      };
    }).sort((a, b) => b.launchedAt - a.launchedAt);
  }
  coins(): Promise<Coin[]> {
    if (!this.cache || Date.now() - this.cache.at > 10_000) {
      const entry = { at: Date.now(), coins: this.readCoins() };
      this.cache = entry;
      entry.coins.catch(() => { if (this.cache === entry) this.cache = null; });
    }
    return this.cache.coins;
  }
  /** Details of a coin that is about to launch, because the launchpad may ask for them within seconds. */
  async planned(repoId: string) {
    const r = (await this.rows())[repoId];
    return r ? { repoId, accountId: r.accountId, repo: r.repo, name: r.name, symbol: r.symbol, description: r.description } : null;
  }
  async tokenOf(repoId: number): Promise<string> {
    return (await this.rows())[repoId]?.mint ?? this.derive("mint", repoId).publicKey.toBase58();
  }
  async isLaunched(repoId: number): Promise<boolean> {
    return (await this.rpc.getAccountInfo(key(await this.tokenOf(repoId)))) !== null;
  }
  async launchesInLastDay(accountId: number): Promise<number> {
    return (await this.readCoins()).filter((c) => c.accountId === String(accountId) && c.launchedAt > now() - DAY).length;
  }
  async today() {
    const start = Math.floor(now() / DAY) * DAY;
    return { used: (await this.readCoins()).filter((c) => c.launchedAt >= start).length, limit: this.o.dailyLimit };
  }

  launch(i: LaunchOrder): Promise<string> {
    return this.inTurn(async () => {
      if (await this.isLaunched(i.repoId)) return this.tokenOf(i.repoId);
      const mint = this.derive("mint", i.repoId), createKey = this.derive("vault", i.repoId);
      const [multisigPda] = squads.getMultisigPda({ createKey: createKey.publicKey });
      const [vault] = squads.getVaultPda({ multisigPda, index: 0 });
      const notes = this.notes(), opening = await this.opening(i, { payer: this.bot.publicKey, vault, mint: mint.publicKey, notes });

      // written first, so a coin can never exist without its owner on record
      const rows = await this.rows();
      rows[i.repoId] = { accountId: String(i.accountId), repo: i.repo, name: i.name, symbol: i.symbol, at: now(), mint: mint.publicKey.toBase58(), multisig: multisigPda.toBase58(), description: i.description, ...notes };
      await this.store.write(`${this.id}:coins`, JSON.stringify(rows));

      const bot = this.bot.publicKey;
      if (!(await this.rpc.getAccountInfo(multisigPda))) {
        const [programConfig] = squads.getProgramConfigPda({});
        const { treasury } = await squads.accounts.ProgramConfig.fromAccountAddress(this.rpc, programConfig);
        await this.send([
          squads.instructions.multisigCreateV2({
            treasury, creator: bot, multisigPda, createKey: createKey.publicKey, configAuthority: this.o.admin, threshold: 1, timeLock: this.o.wait, rentCollector: bot,
            members: [{ key: bot, permissions: Permissions.all() }, { key: this.o.admin, permissions: Permissions.fromPermissions([Permission.Vote]) }],
          }),
          SystemProgram.transfer({ fromPubkey: bot, toPubkey: vault, lamports: RESERVE }),
        ], [createKey], 200_000, MAX_LAUNCH_COST);
      }
      await this.send([
        ...opening,
        new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(`clankrepo repo=${i.repoId} owner=${i.accountId}`) }),
      ], [mint], 600_000, MAX_LAUNCH_COST);
      return mint.publicKey.toBase58();
    });
  }

  // ---------------------------------------------------------------- paying out
  async walletAddress(text: string): Promise<string | null> {
    let to: PublicKey;
    try { to = key(text); } catch { return null; }
    if (!PublicKey.isOnCurve(to.toBytes())) return null;
    // a coin or an account that holds coins would swallow the SOL
    const a = await this.rpc.getAccountInfo(to);
    return !a || (a.owner.equals(SystemProgram.programId) && !a.executable) ? to.toBase58() : null;
  }

  private settled = (w: Wallet | undefined): Wallet =>
    !w ? { current: null, pending: null, readyAt: 0 } : w.pending && w.readyAt <= now() ? { current: w.pending, pending: null, readyAt: 0 } : w;
  payoutOf = async (accountId: number): Promise<Payout> => this.settled((await this.wallets())[accountId]);

  /** The first address works at once. A change waits 3 days first. */
  requestPayout(accountId: number, to: string): Promise<void> {
    return this.inTurn(async () => {
      const all = await this.wallets(), w = this.settled(all[accountId]);
      all[accountId] = w.current ? { ...w, pending: to, readyAt: now() + CHANGE_DELAY } : { current: to, pending: null, readyAt: 0 };
      await this.store.write(`${this.id}:wallets`, JSON.stringify(all));
    });
  }

  /** Writes a withdrawal down in the coin's vault, as its next one, and approves it. */
  private async propose(c: Pick<Live, "multisig" | "vault" | "nextIndex">, instructions: TransactionInstruction[], first: TransactionInstruction[] = []) {
    const { multisig: multisigPda, vault, nextIndex: transactionIndex } = c, member = this.bot.publicKey, { blockhash } = await this.rpc.getLatestBlockhash();
    return this.send([
      ...first,
      squads.instructions.vaultTransactionCreate({
        multisigPda, transactionIndex, creator: member, vaultIndex: 0, ephemeralSigners: 0,
        transactionMessage: new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions }),
      }),
      squads.instructions.proposalCreate({ multisigPda, transactionIndex, creator: member }),
      squads.instructions.proposalApprove({ multisigPda, transactionIndex, member }),
    ], [], 200_000);
  }
  private async finish(multisigPda: PublicKey, transactionIndex: bigint) {
    const { instruction } = await squads.instructions.vaultTransactionExecute({ connection: this.rpc, multisigPda, transactionIndex, member: this.bot.publicKey });
    return this.send([
      instruction,
      // gives the bot back what the two records cost
      squads.instructions.vaultTransactionAccountsClose({ multisigPda, rentCollector: this.bot.publicKey, transactionIndex }),
    ], [], 300_000);
  }

  private async paid(repoId: string, book: Book, slot: number) {
    const { paying: _, ...rest } = book;
    await this.save(repoId, { ...rest, slot: slot || rest.slot });
  }

  /** Withdraws all that `who`, or the owner, has in a coin. If its vault has a wait, or sending fails, `settle` finishes it later. */
  pay(repoId: string, who?: number): Promise<void> {
    return this.inTurn(async () => {
      const before = await this.one(repoId), me = String(who ?? before.row.accountId), { current } = await this.payoutOf(Number(me));
      if (!current || before.book.paying || BigInt(this.dueOf(before)[me] ?? 0) < BigInt(PADS[this.id].min!)) throw new Error("nothing to withdraw");
      const c = await this.counted(repoId), { book, inVault, vault, multisig: multisigPda, nextIndex: transactionIndex, timeLock } = c;
      const mine = BigInt(book.credits[me] ?? 0);
      // the treasury may be an empty account, which can't receive less than this
      const cut = BigInt(book.cut) >= RESERVE ? BigInt(book.cut) : 0n;
      if (mine < RESERVE || mine + cut > inVault) throw new Error("the vault holds less than its book says");
      add(book, me, -mine);
      book.cut = String(BigInt(book.cut) - cut);
      book.paying = { index: String(transactionIndex), who: me, to: current, amount: String(mine), cut: String(cut), at: now() };
      // written first: if this machine stops halfway, `reconcile` finds out on Solana what happened
      await this.save(repoId, book);

      const pays = (to: PublicKey, lamports: bigint) => SystemProgram.transfer({ fromPubkey: vault, toPubkey: to, lamports });
      book.slot = await this.propose(c, [pays(key(current), mine), ...(cut ? [pays(this.o.treasury, cut)] : [])]) || book.slot;
      await this.save(repoId, book);
      if (timeLock) return;
      try {
        await this.paid(repoId, book, await this.finish(multisigPda, transactionIndex));
      } catch (e) { console.error(`${this.id} withdrawal for ${repoId}, will try again:`, brief(e)); }
    });
  }

  /** Sends every withdrawal whose wait is over, and completes coins' notes. */
  settle(): Promise<void> {
    return this.inTurn(async () => {
      for (const { repoId, multisig, book, readyAt, nextIndex, missing } of await this.live()) {
        const found = await missing?.().catch((e) => console.error(`${this.id} notes for ${repoId}:`, brief(e)));
        if (found) {
          const rows = await this.rows();
          await this.store.write(`${this.id}:coins`, JSON.stringify({ ...rows, [repoId]: { ...rows[repoId], ...found } }));
        }
        const p = book.paying;
        if (!p || BigInt(p.index) >= nextIndex || readyAt + 30 > now()) continue;
        await this.finish(multisig, BigInt(p.index)).then((slot) => this.paid(repoId, book, slot)).catch((e) => console.error(`${this.id} withdrawal for ${repoId}:`, brief(e)));
      }
    });
  }

  // ---------------------------------------------------------------- sharing fees with other people
  private change = <T>(repoId: number, job: (c: Live) => T): Promise<T> => this.inTurn(async () => {
    const c = await this.counted(String(repoId)), out = job(c);
    await this.save(c.repoId, c.book);
    return out;
  });
  readonly fund: Fund = {
    ownerOf: async (repoId) => {
      const row = (await this.rows())[repoId];
      return row && (await this.isLaunched(repoId)) ? Number(row.accountId) : null;
    },
    // fees earned until now are divided the old way first
    split: (repoId, people: Person[]) => this.change(repoId, ({ book }) => { book.split = people; }),
    reserve: (repoId, issue, amount, by) => this.change(repoId, ({ book, row }) => {
      const has = book.bounties[issue];
      if (has) return has.comment === by.comment ? { ok: true } : { ok: false, has: has.amount };
      const mine = BigInt(book.credits[row.accountId] ?? 0);
      if (mine < amount) return { ok: false, short: String(mine) };
      add(book, row.accountId, -amount);
      book.bounties[issue] = { ...by, amount: String(amount), at: now() };
      return { ok: true };
    }),
    cancel: (repoId, issue) => this.inTurn(async () => {
      const { book, row } = await this.one(String(repoId)), b = book.bounties[issue];
      if (!b || b.to) return null;
      add(book, row.accountId, BigInt(b.amount));
      delete book.bounties[issue];
      await this.save(String(repoId), book);
      return b.amount;
    }),
    award: (repoId, issue, to) => this.edit(repoId, issue, (b, book, owner) => {
      if (b.to) return;
      add(book, to?.id ?? owner, BigInt(b.amount));
      b.to = to ? { login: to.login, pr: to.pr } : "owner";
    }),
    lost: (repoId, issue, gone) => this.edit(repoId, issue, (b, book, owner) => {
      if (b.to) return;
      if (!gone) delete b.lostSince;
      else if (now() - (b.lostSince ??= now()) > LOST) {
        add(book, owner, BigInt(b.amount));
        delete book.bounties[issue];
      }
    }),
    announced: (repoId, issue) => this.edit(repoId, issue, (b, book) => { if (b.to) delete book.bounties[issue]; }),
    bounties: async () => {
      const [books, rows] = await Promise.all([this.books(), this.rows()]);
      return Object.entries(books).flatMap(([repoId, b]) => Object.entries(b.bounties).map(([issue, x]) => ({ ...x, repoId: Number(repoId), issue: Number(issue), repo: rows[repoId]!.repo, owner: Number(rows[repoId]!.accountId) })));
    },
  };
  /** A bounty's money is already set aside, so this only moves it inside the book. */
  private edit = (repoId: number, issue: number, job: (b: Bounty, book: Book, owner: string) => void): Promise<void> => this.inTurn(async () => {
    const book = (await this.books())[repoId], row = (await this.rows())[repoId], b = book?.bounties[issue];
    if (!book || !row || !b) return;
    job(b, book, row.accountId);
    await this.save(String(repoId), book);
  });
}
