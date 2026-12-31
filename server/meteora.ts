// Our own launchpad, on Solana. It runs on Meteora's bonding curve program, with settings that are ours and can't be changed
// once made. Every coin starts at a value of 30 SOL, trades at 1.25%, and moves to a normal Meteora pool once buyers have put in
// about 87 SOL. That money is then locked for good, and keeps earning the same fee.
// Meteora keeps a fifth of the fee. The rest is the coin's creator's, which is its vault, so only the vault can fetch it.
// The instructions are written out here because Meteora's own library needs a different Solana library; a test checks them against it.
import { PublicKey, SystemProgram, TransactionInstruction, type AccountInfo, type Connection, type Keypair } from "@solana/web3.js";
import type { LaunchOrder } from "./chain.ts";
import { SolanaPad, type At, type Earned, type Notes, type SolanaOptions } from "./solana.ts";
import type { Store } from "./store.ts";

const key = (s: string) => new PublicKey(s);
export const DBC = key("dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN");
/** Meteora's normal pools, where a coin trades once its curve has sold out. */
export const DAMM = key("cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG");
/** The settings Meteora uses for pools that bring their own fee. */
export const DAMM_CONFIG = key("A8gMrEPJkacWkcb3DGwtJwTe16HktSEfvwtuDh2MCtck");
export const SOL = key("So11111111111111111111111111111111111111112");
export const TOKEN = key("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022 = key("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA = key("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = SystemProgram.programId;
/** What an account that holds wrapped SOL keeps back. */
const TOKEN_ACCOUNT = 2_039_280;
const SUPPLY = 10 ** 15;

const pda = (program: PublicKey, ...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s as string)), program)[0];
export const ataOf = (owner: PublicKey, mint = SOL, program = TOKEN) => pda(ATA, owner.toBytes(), program.toBytes(), mint.toBytes());
export const AUTHORITY = pda(DBC, "pool_authority"), EVENTS = pda(DBC, "__event_authority");
export const DAMM_AUTHORITY = pda(DAMM, "pool_authority"), DAMM_EVENTS = pda(DAMM, "__event_authority");
const poolSeeds = (config: PublicKey, mint: PublicKey) => {
  const [low, high] = [mint.toBuffer(), SOL.toBuffer()].sort(Buffer.compare) as [Buffer, Buffer];
  return ["pool", config.toBytes(), high, low];
};
export const poolOf = (config: PublicKey, mint: PublicKey) => pda(DBC, ...poolSeeds(config, mint));
export const dammPoolOf = (mint: PublicKey) => pda(DAMM, ...poolSeeds(DAMM_CONFIG, mint));
export const vaultOf = (pool: PublicKey, mint: PublicKey) => pda(DBC, "token_vault", mint.toBytes(), pool.toBytes());
export const dammVaultOf = (pool: PublicKey, mint: PublicKey) => pda(DAMM, "token_vault", mint.toBytes(), pool.toBytes());
/** Whoever holds a position's NFT may claim its fees. */
export const positionOf = (nft: PublicKey) => pda(DAMM, "position", nft.toBytes());
export const nftAccountOf = (nft: PublicKey) => pda(DAMM, "position_nft_account", nft.toBytes());

const at = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const num = (bytes: number, n: bigint | number) => { const b = Buffer.alloc(bytes); for (let i = 0, x = BigInt(n); i < bytes; i++, x >>= 8n) b[i] = Number(x & 255n); return b; };
const text = (s: string) => { const b = Buffer.from(s); return Buffer.concat([num(4, b.length), b]); };
const does = (programId: PublicKey, name: string, keys: TransactionInstruction["keys"], ...data: Uint8Array[]) =>
  new TransactionInstruction({ programId, keys, data: Buffer.concat([Buffer.from(name, "hex"), ...data]) });

/** Makes the settings every coin of ours starts with. Done once, by scripts/launchpad-config.ts. */
export function createConfig(i: { payer: PublicKey; config: PublicKey; treasury: PublicKey }) {
  return does(DBC, "09ca18cb8fd4fc51", [
    // the treasury is named for the part of the fee that isn't the creator's, which is nothing, and for unsold coins, which are burned
    at(i.config, true, true), at(i.treasury), at(i.treasury), at(SOL), at(i.payer, true, true), at(SYSTEM), at(EVENTS), at(DBC),
  ],
  num(8, 12_500_000), Buffer.alloc(19), num(1, 0), // the fee, in billionths: 1.25%, always. No extra fee when prices swing
  Buffer.from([0, 1, 1, 1, 6]), // fees in SOL; moves to a DAMM v2 pool; clock time; Token 2022; 6 decimals
  Buffer.from([0, 0, 0, 100]), // all the money that moves is locked for good, in the creator's name
  num(8, 87_292_630_727n), num(16, 101_036_978_731_025_605n), // SOL to raise, and the first price
  Buffer.alloc(40), // nobody gets coins set aside
  Buffer.from([6]), Buffer.from([1]), num(8, SUPPLY), num(8, SUPPLY), // our own fee after the move; a billion coins, before and after
  Buffer.from([100, 1]), // the whole fee is the creator's; name and picture can never be changed
  Buffer.from([0, 0]), Buffer.from([0, 0]), num(2, 125), // moving is free; afterwards fees stay in SOL, at 1.25%
  num(8, 0), Buffer.alloc(26), Buffer.alloc(17), Buffer.alloc(1), Buffer.alloc(2), Buffer.alloc(2), // launching is free, and nothing unlocks later
  num(4, 1), num(16, 373_518_099_210_178_534n), num(16, 109_013_582_101_779_469_644_158_283_228_372n), // one curve, to a value of 410 SOL
  num(1, 0)); // no tax on sending coins
}

/** A new coin. Its creator has to sign, which a vault can't do here, so whoever pays starts it and hands it over at once. */
export function create(i: { payer: PublicKey; creator: PublicKey; config: PublicKey; mint: PublicKey; name: string; symbol: string; uri: string }) {
  const pool = poolOf(i.config, i.mint);
  return [
    does(DBC, "a976334e916edc9b", [
      at(i.config), at(AUTHORITY), at(i.payer, false, true), at(i.mint, true, true), at(SOL), at(pool, true), at(vaultOf(pool, i.mint), true), at(vaultOf(pool, SOL), true),
      at(i.payer, true, true), at(TOKEN), at(TOKEN_2022), at(SYSTEM), at(EVENTS), at(DBC),
    ], text(i.name), text(i.symbol), text(i.uri)),
    does(DBC, "1407a9213a93a621", [at(pool, true), at(i.config), at(i.payer, false, true), at(i.creator), at(EVENTS), at(DBC)]),
  ];
}

const opened = (payer: PublicKey, owner: PublicKey, mint: PublicKey, program: PublicKey) =>
  does(ATA, "01", [at(payer, true, true), at(ataOf(owner, mint, program), true), at(owner), at(mint), at(SYSTEM), at(program)]);
/** Accounts the vault needs before it can fetch fees. The one for the coin stays empty, because fees are only taken in SOL. */
export const prepare = (i: { payer: PublicKey; vault: PublicKey; mint: PublicKey }) => [opened(i.payer, i.vault, SOL, TOKEN), opened(i.payer, i.vault, i.mint, TOKEN_2022)];
export const claimCurve = (i: { vault: PublicKey; mint: PublicKey; config: PublicKey }) => {
  const pool = poolOf(i.config, i.mint);
  return does(DBC, "52dcfabd03556b2d", [
    at(AUTHORITY), at(pool, true), at(ataOf(i.vault, i.mint, TOKEN_2022), true), at(ataOf(i.vault), true), at(vaultOf(pool, i.mint), true), at(vaultOf(pool, SOL), true),
    at(i.mint), at(SOL), at(i.vault, false, true), at(TOKEN_2022), at(TOKEN), at(EVENTS), at(DBC),
  ], Buffer.alloc(16, 255));
};
export const claimPool = (i: { vault: PublicKey; mint: PublicKey; nft: PublicKey }) => {
  const pool = dammPoolOf(i.mint);
  return does(DAMM, "b4269a118521a2d3", [
    at(DAMM_AUTHORITY), at(pool), at(positionOf(i.nft), true), at(ataOf(i.vault, i.mint, TOKEN_2022), true), at(ataOf(i.vault), true), at(dammVaultOf(pool, i.mint), true), at(dammVaultOf(pool, SOL), true),
    at(i.mint), at(SOL), at(nftAccountOf(i.nft)), at(i.vault, false, true), at(TOKEN_2022), at(TOKEN), at(DAMM_EVENTS), at(DAMM),
  ]);
};
/** Turns the vault's wrapped SOL into plain SOL, and gives `payer` back what the account cost. */
export const unwrap = (i: { payer: PublicKey; vault: PublicKey }) => [
  does(TOKEN, "09", [at(ataOf(i.vault), true), at(i.vault, true), at(i.vault, false, true)]),
  SystemProgram.transfer({ fromPubkey: i.vault, toPubkey: i.payer, lamports: TOKEN_ACCOUNT }),
];

const read = (b: Buffer, o: number, bytes: number) => BigInt(`0x${Buffer.from(b.subarray(o, o + bytes)).reverse().toString("hex")}`);
const isAt = (b: Buffer, o: number, who: PublicKey) => b.subarray(o, o + 32).equals(who.toBuffer());
const theirs = (a: AccountInfo<Buffer> | null | undefined, program: PublicKey, size: number) => (a?.owner.equals(program) && a.data.length >= size ? a.data : null);

/** What a coin has earned and is worth, from its curve, its later pool, and the vault's position in that pool. */
export function state([curve, pool, position]: (AccountInfo<Buffer> | null | undefined)[], vault: PublicKey) {
  const c = theirs(curve, DBC, 424), p = theirs(pool, DAMM, 1112), q = theirs(position, DAMM, 408);
  const moved = c?.[305] === 1, now = moved && p ? read(p, 456, 16) : c ? read(c, 280, 16) : 0n;
  // the pool keeps count of what one unit of money has ever earned; a position remembers where that count stood when it last claimed
  const since = p && q ? BigInt.asUintN(256, read(p, 520, 32) - read(q, 104, 32)) : 0n;
  return {
    moved, onCurve: c && isAt(c, 104, vault) ? read(c, 360, 8) : 0n,
    inPool: q ? read(q, 144, 8) + ((read(q, 152, 16) + read(q, 168, 16) + read(q, 184, 16)) * since >> 128n) : 0n,
    cap: (Number(now) / 2 ** 64) ** 2 * SUPPLY / 1e9,
  };
}

export class OwnPad extends SolanaPad {
  readonly id = "clankrepo";
  protected readonly label = "clankrepo own";
  private config: PublicKey;

  constructor(rpc: Connection, bot: Keypair, store: Store, o: SolanaOptions & { config: PublicKey }) {
    super(rpc, bot, store, o);
    this.config = o.config;
  }

  protected override notes = () => ({ config: this.config.toBase58() });
  protected opening = async (i: LaunchOrder, w: At) =>
    create({ payer: w.payer, creator: w.vault, config: this.config, mint: w.mint, name: i.name, symbol: i.symbol, uri: i.contractURI });
  protected watched = (mint: PublicKey, _: PublicKey, n: Notes) =>
    [poolOf(key(n.config!), mint), dammPoolOf(mint), ...(n.position ? [positionOf(key(n.position))] : [])];
  protected earned = (accounts: (AccountInfo<Buffer> | null)[], w: At): Earned => {
    const { moved, onCurve, inPool, cap } = state(accounts, w.vault), { config, position } = w.notes;
    return {
      cap, owed: onCurve + inPool,
      bring: () => prepare(w),
      sign: () => [onCurve ? claimCurve({ ...w, config: key(config!) }) : claimPool({ ...w, nft: key(position!) }), ...unwrap(w)],
      ...(moved && !position ? { missing: () => this.find(w) } : {}),
    };
  };

  /** Meteora moves a sold-out coin itself, and gives the vault an NFT for the locked money. Its address can't be known before. */
  private async find(w: At): Promise<Notes | null> {
    const { value } = await this.rpc.getTokenAccountsByOwner(w.vault, { programId: TOKEN_2022 });
    // anyone can send the vault tokens, so only the largest locked position in this coin's own pool counts
    const nfts = value.map((a) => new PublicKey(a.account.data.subarray(0, 32))).filter((nft, i) => nftAccountOf(nft).equals(value[i]!.pubkey)).slice(0, 100);
    const pool = dammPoolOf(w.mint), found = nfts.length ? await this.rpc.getMultipleAccountsInfo(nfts.map(positionOf)) : [];
    const locked = found.map((a) => { const d = theirs(a, DAMM, 408); return d && isAt(d, 8, pool) ? read(d, 184, 16) : 0n; });
    const most = locked.reduce((a, b) => (b > a ? b : a), 0n);
    return most ? { position: nfts[locked.indexOf(most)]!.toBase58() } : null;
  }
}
