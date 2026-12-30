// pump.fun, on Solana. Creator fees wait in pump.fun's own accounts, and anyone can move them on, but only to the coin's
// creator, which is its vault. The instructions are written out here because pump.fun's own library is very large; a test
// checks them against that library's output.
import { PublicKey, SystemProgram, TransactionInstruction, type AccountInfo } from "@solana/web3.js";
import type { LaunchOrder } from "./chain.ts";
import { SolanaPad, type Earned } from "./solana.ts";

const key = (s: string) => new PublicKey(s);
export const PUMP = key("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
/** PumpSwap, where a coin trades once its curve has sold out. */
export const SWAP = key("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const MAYHEM = key("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");
const SOL = key("So11111111111111111111111111111111111111112");
const TOKEN = key("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = key("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA = key("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = SystemProgram.programId;
/** The most rent either kind of account keeps back. Below this, pump.fun may leave fees where they are. */
const EMPTY = 890_880n, TOKEN_ACCOUNT = 2_039_280n;

const pda = (program: PublicKey, ...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s as string)), program)[0];
const ataOf = (owner: PublicKey, mint = SOL, program = TOKEN) => pda(ATA, owner.toBytes(), program.toBytes(), mint.toBytes());
const EVENTS = pda(PUMP, "__event_authority"), SWAP_EVENTS = pda(SWAP, "__event_authority");
export const GLOBAL = pda(PUMP, "global");
export const curveOf = (mint: PublicKey) => pda(PUMP, "bonding-curve", mint.toBytes());
export const poolOf = (mint: PublicKey) => pda(SWAP, "pool", new Uint8Array(2), pda(PUMP, "pool-authority", mint.toBytes()).toBytes(), mint.toBytes(), SOL.toBytes());
export const feesOf = (creator: PublicKey) => pda(PUMP, "creator-vault", creator.toBytes());
const swapFeesOf = (creator: PublicKey) => pda(SWAP, "creator_vault", creator.toBytes());

const at = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const text = (s: string) => { const b = Buffer.from(s), n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
const does = (programId: PublicKey, name: string, keys: TransactionInstruction["keys"]) => new TransactionInstruction({ programId, keys, data: Buffer.from(name, "hex") });

/** An ordinary coin that trades against SOL. */
export function create(i: { payer: PublicKey; creator: PublicKey; mint: PublicKey; name: string; symbol: string; uri: string }) {
  const curve = curveOf(i.mint), mayhem = pda(MAYHEM, "sol-vault");
  return new TransactionInstruction({
    programId: PUMP,
    keys: [
      at(i.mint, true, true), at(pda(PUMP, "mint-authority")), at(curve, true), at(ataOf(curve, i.mint, TOKEN_2022), true), at(GLOBAL), at(i.payer, true, true),
      at(SYSTEM), at(TOKEN_2022), at(ATA), at(MAYHEM, true), at(pda(MAYHEM, "global-params")), at(mayhem, true), at(pda(MAYHEM, "mayhem-state", i.mint.toBytes()), true),
      at(ataOf(mayhem, i.mint, TOKEN_2022), true), at(EVENTS), at(PUMP),
    ],
    data: Buffer.concat([
      Buffer.from("d6904cec5f8b31b4", "hex"), text(i.name), text(i.symbol), text(i.uri), i.creator.toBuffer(),
      Buffer.alloc(11), // no mayhem mode (1), no cashback (1), the usual creator fee (8), fees to the creator and not to holders (1)
    ]),
  });
}

/** Moves everything a coin has earned to its creator. `pool` is its PumpSwap pool, if it has one. */
export function collect(i: { payer: PublicKey; creator: PublicKey; mint: PublicKey; pool: Uint8Array | null }): TransactionInstruction[] {
  const curve = curveOf(i.mint), fees = feesOf(i.creator), swapFees = swapFeesOf(i.creator);
  return [
    // the curve sets newer trades' fees aside until someone asks for them, and so does the pool
    does(PUMP, "20f6bf3408c949ba", [
      at(i.payer, true, true), at(GLOBAL), at(i.mint), at(SOL), at(TOKEN), at(ATA), at(SYSTEM), at(curve, true), at(ataOf(curve), true), at(fees, true), at(ataOf(fees), true), at(EVENTS), at(PUMP),
    ]),
    ...(i.pool ? [
      does(SWAP, "20f6bf3408c949ba", [
        at(i.payer, true, true), at(pda(SWAP, "global_config")), at(poolOf(i.mint), true), at(SOL), at(TOKEN), at(new PublicKey(i.pool.subarray(171, 203)), true), at(swapFees), at(ataOf(swapFees), true),
        at(SYSTEM), at(ATA), at(SWAP_EVENTS), at(SWAP),
      ]),
      // from PumpSwap's wrapped SOL to plain SOL beside the curve's fees
      does(SWAP, "8b348655e4e56cf1", [
        at(SOL), at(TOKEN), at(SYSTEM), at(ATA), at(i.creator), at(swapFees, true), at(ataOf(swapFees), true), at(fees, true), at(SWAP_EVENTS), at(SWAP),
      ]),
    ] : []),
    does(PUMP, "1416567bc61cdb84", [at(i.creator, true), at(fees, true), at(SYSTEM), at(EVENTS), at(PUMP)]),
  ];
}

const u64 = (b: Buffer | undefined, o: number) => (b && b.length >= o + 8 ? b.readBigUInt64LE(o) : 0n);
const isAt = (b: Buffer | undefined, o: number, who: PublicKey) => !!b && b.length >= o + 32 && b.subarray(o, o + 32).equals(who.toBuffer());

/** The accounts `read` needs: the curve, its fees, the pool, its fees, and what the pool holds of the coin and of SOL. */
export const watch = (mint: PublicKey, creator: PublicKey) => {
  const pool = poolOf(mint);
  return [curveOf(mint), feesOf(creator), pool, ataOf(swapFeesOf(creator)), ataOf(pool, mint, TOKEN_2022), ataOf(pool)];
};

/** What a coin has earned and is worth. */
export function read([curve, fees, pool, swapFees, poolTokens, poolSol]: (AccountInfo<Buffer> | null | undefined)[], creator: PublicKey) {
  // pump.fun's team can hand a coin to another creator. What it had earned by then still reached the old one.
  const ours = isAt(curve?.data, 49, creator), poolOurs = isAt(pool?.data, 211, creator);
  const beside = BigInt(fees?.lamports ?? 0), wrapped = u64(swapFees?.data, 64) + (poolOurs ? u64(pool?.data, 279) : 0n);
  const owed = (beside > EMPTY ? beside - EMPTY : 0n) + (ours ? u64(curve?.data, 125) : 0n) + (poolOurs && wrapped > TOKEN_ACCOUNT ? wrapped : 0n);
  // once a coin has moved, only its pool has a price. The pool's own count of SOL can be off by a signed amount it keeps
  const moved = !!pool && pool.data.length >= 261;
  const off = moved ? Number(pool.data.readBigUInt64LE(245)) + Number(pool.data.readBigInt64LE(253)) * 2 ** 64 : 0;
  const tokens = Number(moved ? u64(poolTokens?.data, 64) : u64(curve?.data, 8)), sol = moved ? Number(u64(poolSol?.data, 64)) + off : Number(u64(curve?.data, 16));
  const supply = Number(u64(curve?.data, 40));
  return { ours, poolOurs, owed, cap: tokens > 0 ? (sol / tokens) * supply / 1e9 : 0 };
}

export class PumpPad extends SolanaPad {
  readonly id = "pumpfun";
  protected readonly label = "clankrepo pumpfun";

  protected opening = async (i: LaunchOrder, w: { payer: PublicKey; vault: PublicKey; mint: PublicKey }) =>
    create({ payer: w.payer, creator: w.vault, mint: w.mint, name: i.name, symbol: i.symbol, uri: i.contractURI });
  protected watched = (mint: PublicKey, vault: PublicKey) => watch(mint, vault);
  protected earned = (accounts: (AccountInfo<Buffer> | null)[], w: { payer: PublicKey; vault: PublicKey; mint: PublicKey }): Earned => {
    const { ours, poolOurs, owed, cap } = read(accounts, w.vault);
    return {
      cap, owed,
      bring: () => {
        const all = collect({ payer: w.payer, creator: w.vault, mint: w.mint, pool: poolOurs ? accounts[2]!.data : null });
        return ours ? all : all.slice(1); // the curve would pay its new creator, and refuses to pay us
      },
    };
  };
}
