// Builds the one Raydium LaunchLab instruction that starts a StonkFun coin, as https://stonkfun.xyz/developers asks.
// Written out here because Raydium's own library is very large; a test checks it against that library's output.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

const key = (s: string) => new PublicKey(s);
export const LAUNCHLAB = key("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
/** StonkFun's standard launch: half a percent of every trade goes to the pool's creator. */
export const PLATFORM = key("4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7");
const SOL = key("So11111111111111111111111111111111111111112");
const TOKEN = key("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = key("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const DECIMALS = 6;
const SUPPLY = 1_000_000_000_000_000n;
const FOR_SALE = 793_100_000_000_000n;

const pda = (...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s as string)), LAUNCHLAB)[0];
const CONFIG = pda("global_config", SOL.toBytes(), new Uint8Array(3));
const ALLOWED = pda("platform_allow_config", PLATFORM.toBytes(), CONFIG.toBytes());
const CURVE_RULE = pda("platform_curve_rule", PLATFORM.toBytes(), CONFIG.toBytes());
export const poolOf = (mint: PublicKey) => pda("pool", mint.toBytes(), SOL.toBytes());

const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const text = (s: string) => { const b = Buffer.from(s), n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };

export function initialize(i: { payer: PublicKey; creator: PublicKey; mint: PublicKey; name: string; symbol: string; uri: string; raise: bigint }) {
  const pool = poolOf(i.mint);
  const at = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  return new TransactionInstruction({
    programId: LAUNCHLAB,
    keys: [
      at(i.payer, true, true), at(i.creator), at(CONFIG), at(PLATFORM), at(pda("vault_auth_seed")), at(pool, true), at(i.mint, true, true), at(SOL),
      at(pda("pool_vault", pool.toBytes(), i.mint.toBytes()), true), at(pda("pool_vault", pool.toBytes(), SOL.toBytes()), true),
      at(TOKEN_2022), at(TOKEN), at(SystemProgram.programId), at(pda("__event_authority")), at(LAUNCHLAB), at(ALLOWED), at(CURVE_RULE),
    ],
    data: Buffer.concat([
      Buffer.from("25be7ede2c9aab11", "hex"), Buffer.from([DECIMALS]), text(i.name), text(i.symbol), text(i.uri),
      Buffer.from([0]), u64(SUPPLY), u64(FOR_SALE), u64(i.raise), Buffer.from([1]), // constant-product curve that moves to Raydium CPMM
      Buffer.alloc(36), // no vesting (24), fees in SOL (1), no transfer tax (1, and the 10 it would have filled)
    ]),
  });
}

/**
 * How much SOL the curve raises, from StonkFun's pricing. It ignores coins that don't match its published settings,
 * and an ignored coin's owner is never paid, so anything that differs from what `initialize` builds stops the launch.
 */
export function raiseFrom(pricing: any): bigint {
  const c = pricing?.curve, same = {
    program: c?.programId === LAUNCHLAB.toBase58(), config: c?.configId === CONFIG.toBase58(), platform: pricing?.platform?.standard === PLATFORM.toBase58(),
    allowed: pricing?.allowConfig?.standard === ALLOWED.toBase58(), rule: pricing?.curveRule?.standard === CURVE_RULE.toBase58(),
    curve: c?.curveType === "ConstantCurve" && c?.migrateType === "cpmm" && c?.cpmmCreatorFeeOn === 0 && c?.baseDecimals === DECIMALS,
    supply: c?.supply === String(SUPPLY) && c?.totalSellA === String(FOR_SALE), quote: pricing?.quote?.mint === SOL.toBase58(),
    raise: /^\d{1,13}$/.test(pricing?.raise?.raw) && Number(pricing.raise.raw) > 0,
  };
  const off = Object.entries(same).filter(([, ok]) => !ok).map(([k]) => k);
  if (off.length) throw new Error(`StonkFun changed its launch settings: ${off.join(", ")}`);
  return BigInt(pricing.raise.raw);
}

/** Market value of the whole supply in SOL, from a pool account. */
export function capSol(pool: Uint8Array | undefined): number {
  if (!pool || pool.length < 69) return 0;
  const b = Buffer.from(pool);
  const [supply, virtualA, virtualB, realA, realB] = [21, 37, 45, 53, 61].map((o) => Number(b.readBigUInt64LE(o))) as [number, number, number, number, number];
  return virtualA > realA ? ((virtualB + realB) / (virtualA - realA)) * supply / 1e9 : 0;
}
