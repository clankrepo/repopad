// What every Solana launchpad shares. There's no contract of ours there. Each coin's fees go to its own Squads vault, where every
// only this server can start a withdrawal. The store holds which GitHub account owns which coin; a note in
// each launch transaction says the same, so the list can be rebuilt.
import { createHmac } from "node:crypto";
import * as squads from "@sqds/multisig";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
  type AccountInfo,
} from "@solana/web3.js";
import type { Coin, LaunchOrder, Pad, Payout } from "./chain.ts";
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
const PLATFORM_BPS = 1_000n;
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const { Permission, Permissions } = squads.types;

type Row = { accountId: string; repo: string; name: string; symbol: string; at: number; mint: string; multisig: string; description?: string };
type Wallet = { current: string | null; pending: string | null; readyAt: number };
type Waiting = { index: bigint; total: bigint; amount: bigint; to: string; readyAt: number };
type Live = { repoId: string; row: Row; multisig: PublicKey; vault: PublicKey; balance: bigint; cap: number; nextIndex: bigint; timeLock: number; waiting: Waiting | null } & Earned;
/** What a launchpad's own accounts say about a coin. */
export type Earned = {
  /** Market value of the whole supply, in SOL. */
  cap: number;
  /** Fees the launchpad still holds that can be brought into the vault at any time, and how. */
  owed: bigint; bring: () => TransactionInstruction[];
};
export type SolanaOptions = { admin: PublicKey; treasury: PublicKey; dailyLimit: number; wait?: number };

const now = () => Math.floor(Date.now() / 1000);
const key = (s: string) => new PublicKey(s);
export const ownerShare = (total: bigint) => total - (total * PLATFORM_BPS) / 10_000n;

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
  /** The instruction that starts a coin. Runs before anything is recorded or sent. */
  protected abstract opening(i: LaunchOrder, at: { payer: PublicKey; vault: PublicKey; mint: PublicKey }): Promise<TransactionInstruction>;
  /** The launchpad's accounts to read for a coin, and what they say. */
  protected abstract watched(mint: PublicKey, vault: PublicKey): PublicKey[];
  protected abstract earned(accounts: (AccountInfo<Buffer> | null)[], at: { payer: PublicKey; vault: PublicKey; mint: PublicKey }): Earned;

  private rpc: Connection;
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

  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const release = await this.store.lock("wallet:solana", 240_000, 60_000);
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
  private async accounts(keys: PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> {
    const parts = Array.from({ length: Math.ceil(keys.length / 100) }, (_, i) => keys.slice(i * 100, i * 100 + 100));
    return (await Promise.all(parts.map((p) => this.rpc.getMultipleAccountsInfo(p)))).flat();
  }

  private async send(instructions: TransactionInstruction[], signers: Keypair[], units: number, maxCost?: number) {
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
      if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return;
      if (n % 3 === 2) {
        if ((await this.rpc.getBlockHeight()) > lastValidBlockHeight) throw new Error(`transaction ${signature} expired`);
        await this.rpc.sendRawTransaction(raw, { skipPreflight: true }).catch(() => {}); // nodes may drop it
      }
    }
  }

  /** Coins that exist on Solana, with what's in their vaults and any withdrawal on its way. */
  private async live(only?: string): Promise<Live[]> {
    const rows = Object.entries(await this.rows()).filter(([id]) => !only || id === only);
    const at = rows.map(([, r]) => {
      const mint = key(r.mint), multisigPda = key(r.multisig);
      const vault = squads.getVaultPda({ multisigPda, index: 0 })[0];
      return { mint, multisigPda, vault, payer: this.bot.publicKey, watched: this.watched(mint, vault) };
    });
    const got = await this.accounts(at.flatMap((a) => [a.mint, a.vault, a.multisigPda, ...a.watched]));
    const coins = rows.flatMap(([repoId, row], n) => {
      const each = 3 + at[n]!.watched.length, [mint, vault, ms, ...theirs] = got.slice(n * each, n * each + each);
      if (!mint || !ms) return [];
      const m = squads.accounts.Multisig.fromAccountInfo(ms)[0];
      return [{
        repoId, row, multisig: at[n]!.multisigPda, vault: at[n]!.vault, balance: BigInt(vault?.lamports ?? 0), ...this.earned(theirs, at[n]!),
        index: BigInt(m.transactionIndex.toString()), timeLock: m.timeLock,
      }];
    });
    // only the newest withdrawal of a coin can still be waiting: a new one isn't started before the last has ended
    const asked = coins.filter((c) => c.index > 0n);
    const found = await this.accounts(asked.flatMap((c) => [
      squads.getProposalPda({ multisigPda: c.multisig, transactionIndex: c.index })[0], squads.getTransactionPda({ multisigPda: c.multisig, index: c.index })[0],
    ]));
    const waiting = new Map<string, Waiting>();
    asked.forEach((c, n) => {
      const [p, t] = found.slice(n * 2, n * 2 + 2);
      if (!p || !t) return;
      const { status } = squads.accounts.Proposal.fromAccountInfo(p)[0];
      if (!squads.types.isProposalStatusApproved(status)) return;
      const { message } = squads.accounts.VaultTransaction.fromAccountInfo(t)[0];
      const sent = message.instructions.map((x) => ({ to: message.accountKeys[x.accountIndexes[1]!]!.toBase58(), amount: Buffer.from(x.data).readBigUInt64LE(4) }));
      waiting.set(c.repoId, { index: c.index, total: sent.reduce((a, s) => a + s.amount, 0n), amount: sent[0]!.amount, to: sent[0]!.to, readyAt: Number(status.timestamp) + c.timeLock });
    });
    return coins.map(({ index, ...c }) => ({ ...c, nextIndex: index + 1n, waiting: waiting.get(c.repoId) ?? null }));
  }

  private free = (c: Live) => { const n = c.balance - RESERVE - (c.waiting?.total ?? 0n); return n > 0n ? n : 0n; };

  // ---------------------------------------------------------------- the same questions every launchpad answers
  private async readCoins(): Promise<Coin[]> {
    return (await this.live()).map((c): Coin => ({
      pad: this.id, repoId: c.repoId, accountId: c.row.accountId, repo: c.row.repo, token: c.row.mint, launchedAt: c.row.at,
      name: c.row.name, symbol: c.row.symbol, fees: String(ownerShare(this.free(c) + c.owed)), cap: c.cap,
      ...(c.waiting ? { waiting: { amount: String(c.waiting.amount), to: c.waiting.to, readyAt: c.waiting.readyAt, multisig: c.row.multisig, index: String(c.waiting.index) } } : {}),
    })).sort((a, b) => b.launchedAt - a.launchedAt);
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
      const opening = await this.opening(i, { payer: this.bot.publicKey, vault, mint: mint.publicKey });

      // written first, so a coin can never exist without its owner on record
      const rows = await this.rows();
      rows[i.repoId] = { accountId: String(i.accountId), repo: i.repo, name: i.name, symbol: i.symbol, at: now(), mint: mint.publicKey.toBase58(), multisig: multisigPda.toBase58(), description: i.description };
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
        opening,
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

  private async finish(multisigPda: PublicKey, transactionIndex: bigint) {
    const { instruction } = await squads.instructions.vaultTransactionExecute({ connection: this.rpc, multisigPda, transactionIndex, member: this.bot.publicKey });
    await this.send([
      instruction,
      // gives the bot back what the two records cost
      squads.instructions.vaultTransactionAccountsClose({ multisigPda, rentCollector: this.bot.publicKey, transactionIndex }),
    ], [], 200_000);
  }

  /** Withdraws everything a coin has earned. If its vault has a wait, or sending fails, `settle` finishes it later. */
  pay(repoId: string): Promise<void> {
    return this.inTurn(async () => {
      let [c] = await this.live(repoId);
      if (!c) throw new Error("no such coin");
      const { current } = await this.payoutOf(Number(c.row.accountId));
      if (!current || c.waiting || ownerShare(this.free(c) + c.owed) < BigInt(PADS[this.id].min!)) throw new Error("nothing to withdraw");
      if (c.owed) {
        const had = c.balance;
        await this.send(c.bring(), [], 400_000);
        for (let n = 0; c!.balance <= had; n++) { // the next node asked may be a moment behind
          if (n) await new Promise((r) => setTimeout(r, 1_000));
          if (n > 10) throw new Error("the fees were brought in, but can't be seen yet");
          [c] = await this.live(repoId);
        }
      }
      const total = this.free(c!), mine = ownerShare(total);
      const { vault, multisig: multisigPda, nextIndex: transactionIndex } = c!, member = this.bot.publicKey;
      const { blockhash } = await this.rpc.getLatestBlockhash();
      const pays = (to: PublicKey, lamports: bigint) => SystemProgram.transfer({ fromPubkey: vault, toPubkey: to, lamports });
      await this.send([
        squads.instructions.vaultTransactionCreate({
          multisigPda, transactionIndex, creator: member, vaultIndex: 0, ephemeralSigners: 0,
          transactionMessage: new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions: [pays(key(current), mine), pays(this.o.treasury, total - mine)] }),
        }),
        squads.instructions.proposalCreate({ multisigPda, transactionIndex, creator: member }),
        squads.instructions.proposalApprove({ multisigPda, transactionIndex, member }),
      ], [], 200_000);
      if (c!.timeLock) return;
      await this.finish(multisigPda, transactionIndex).catch((e) => console.error(`${this.id} withdrawal for ${repoId}, will try again:`, brief(e)));
    });
  }

  /** Sends every withdrawal whose wait is over. */
  settle(): Promise<void> {
    return this.inTurn(async () => {
      for (const { repoId, multisig: multisigPda, waiting } of await this.live()) {
        if (!waiting || waiting.readyAt + 30 > now()) continue;
        await this.finish(multisigPda, waiting.index).catch((e) => console.error(`${this.id} withdrawal for ${repoId}:`, brief(e)));
      }
    });
  }
}
