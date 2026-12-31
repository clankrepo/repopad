// Who is owed what inside a Solana coin's vault. Only money that has reached the vault is ever written here, so these
// sums can't promise SOL that isn't there. Anything in the vault beyond them is new and hasn't been divided yet.
const PLATFORM_BPS = 1_000n;
export const ownerShare = (total: bigint) => total - (total * PLATFORM_BPS) / 10_000n;

export type Person = { id: number; login: string; percent: number };
export type Bounty = {
  amount: string;
  /** GitHub's permanent id of the issue, and the comment that asked for the bounty. */
  node: string; comment: number; at: number;
  /** When GitHub first said the issue isn't there. */
  lostSince?: number;
  /** Given out, but not announced yet. The money is in someone's credits by then. */
  to?: { login: string; pr: number } | "owner";
};
export type Paying = { index: string; who: string; to: string; amount: string; cut: string; at: number };
export type Book = {
  /** By GitHub account id. */
  credits: Record<string, string>;
  /** ClankRepo's part. */
  cut: string;
  /** Shares of the owner's 90%, for fees from now on. The owner keeps the rest. */
  split: Person[];
  bounties: Record<string, Bounty>;
  /** A withdrawal that was asked for. Its money has left `credits` and `cut`, and maybe the vault. */
  paying?: Paying;
  /** Solana's slot after our last transaction. Older answers are refused. */
  slot?: number;
};
export const blank = (): Book => ({ credits: {}, cut: "0", split: [], bounties: {} });

const sum = (xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);
export const add = (b: Book, who: string | number, n: bigint) => {
  const left = BigInt(b.credits[who] ?? 0) + n;
  if (left < 0n) throw new Error("a credit can't go below zero");
  if (left) b.credits[who] = String(left); else delete b.credits[who];
};
export const held = (b: Book) => sum(Object.values(b.bounties).filter((x) => !x.to).map((x) => x.amount));
/** Everything in the vault that already belongs to someone. */
export const taken = (b: Book) => sum(Object.values(b.credits)) + BigInt(b.cut) + held(b) + (b.paying ? BigInt(b.paying.amount) + BigInt(b.paying.cut) : 0n);

/** Divides new fees. What rounding leaves goes to the owner. */
export function divide(b: Book, owner: string, fresh: bigint): { cut: bigint; credits: [string, bigint][] } {
  const rest = ownerShare(fresh), credits = b.split.map((p): [string, bigint] => [String(p.id), (rest * BigInt(p.percent)) / 100n]);
  return { cut: fresh - rest, credits: [...credits, [owner, rest - credits.reduce((a, [, n]) => a + n, 0n)]] };
}
/** Writes the vault's new fees into the book. `inVault` is all it could pay out right now. */
export function absorb(b: Book, owner: string, inVault: bigint) {
  const fresh = inVault - taken(b);
  if (fresh <= 0n) return;
  const { cut, credits } = divide(b, owner, fresh);
  b.cut = String(BigInt(b.cut) + cut);
  for (const [who, n] of credits) add(b, who, n);
}
/** What each account could collect, with fees that aren't in the book yet. */
export function due(b: Book, owner: string, fresh: bigint): Record<string, string> {
  const after: Book = { ...b, credits: { ...b.credits } };
  for (const [who, n] of divide(b, owner, fresh > 0n ? fresh : 0n).credits) add(after, who, n);
  return after.credits;
}

/** How long a transaction that isn't on Solana could still land there, in seconds, with room to spare. */
const MAY_LAND = 180;
/**
 * Compares a withdrawal with what Solana says about it. `index` is the vault's newest one, `state` that of ours.
 * An executed withdrawal's record is closed in the same transaction, so "none" means it was paid.
 */
export function reconcile(b: Book, index: bigint, state: "approved" | "none" | "executed" | "stopped", now: number): Book {
  const p = b.paying;
  if (!p) return b;
  const landed = index >= BigInt(p.index);
  if (landed ? state === "approved" : now - p.at < MAY_LAND) return b;
  const { paying: _, ...rest } = b, out: Book = { ...rest, credits: { ...b.credits } };
  if (landed && state !== "stopped") return out;
  add(out, p.who, BigInt(p.amount)); // it never left
  out.cut = String(BigInt(out.cut) + BigInt(p.cut));
  return out;
}
