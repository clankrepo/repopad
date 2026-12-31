import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drawBadge } from "../server/badge.ts";
import { absorb, add, blank, due, held, reconcile, taken, type Book } from "../server/book.ts";
import { Prices } from "../server/prices.ts";
import { FileStore } from "../server/store.ts";

test("new fees are divided once, and every lamport belongs to someone", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const b: Book = blank();
  let vault = 0n;
  for (let i = 0; i < 3_000; i++) {
    vault += BigInt(rnd(1_000_003));
    const promised = due(b, "1", vault - taken(b));
    absorb(b, "1", vault);
    assert.equal(taken(b), vault);
    assert.deepEqual(b.credits, promised, "pages show what the book will say");
    absorb(b, "1", vault);
    assert.equal(taken(b), vault, "looking twice changes nothing");
    if (i % 7 === 0) b.split = [{ id: 2, login: "b", percent: rnd(50) + 1 }, { id: 3, login: "c", percent: rnd(50) + 1 }];
    const who = String(rnd(3) + 1), n = BigInt(b.credits[who] ?? 0);
    if (i % 5 === 0) { add(b, who, -n); vault -= n; }
    else if (i % 11 === 0 && n > 1n) { add(b, who, -(n / 2n)); b.bounties[i] = { amount: String(n / 2n), node: "", comment: i, at: 0 }; }
  }
  assert.ok(held(b) > 0n);
  assert.throws(() => add(b, "9", -1n));
  const low = structuredClone(b);
  absorb(low, "1", vault - 5n);
  assert.deepEqual(low, b, "a vault that holds too little adds nothing");
});
test("an unfinished withdrawal follows what Solana says", () => {
  const b: Book = { ...blank(), credits: { 2: "5" }, cut: "1", paying: { index: "4", who: "2", to: "x", amount: "90", cut: "10", at: 1_000 } };
  assert.equal(taken(b), 106n);
  assert.equal(reconcile(b, 3n, "none", 1_100), b, "it may still land");
  const back = reconcile(b, 3n, "none", 1_200);
  assert.deepEqual([back.credits, back.cut, back.paying], [{ 2: "95" }, "11", undefined]);
  assert.equal(reconcile(b, 4n, "approved", 9_999), b);
  for (const s of ["none", "executed"] as const) assert.equal(taken(reconcile(b, 4n, s, 1_001)), 6n);
  assert.equal(taken(reconcile(b, 4n, "stopped", 1_001)), 106n);
  assert.deepEqual(b.credits, { 2: "5" }, "the original isn't changed");
});
test("a badge shows the coin's numbers and can't be broken by its name", () => {
  const c = { pad: "pumpfun", symbol: "FASTDB", cap: 30, market: { usd: 412_000 } } as any;
  assert.match(drawBadge(c, "1234000000"), /aria-label="\$FASTDB, \$412K, 1\.23 SOL earned"/);
  assert.match(drawBadge({ ...c, market: null }, "0"), /\$FASTDB, 30 SOL, 0 SOL earned/);
  assert.match(drawBadge({ ...c, market: null, cap: 0, pad: "bankr" }, "100"), /\$FASTDB, &#60;0\.001 ETH earned/);
  assert.doesNotMatch(drawBadge({ ...c, symbol: `"><script>` }, "0"), /<script|"">/);
});
test("price history is asked for once, kept, and survives an outage", async (t) => {
  const asked: string[] = [];
  let down = false;
  t.mock.method(globalThis, "fetch", async (u: string) => {
    asked.push(u);
    return down ? new Response("<html>", { status: 429 }) : Response.json({ data: { attributes: { ohlcv_list: [[200, 3, 9, 1, 4, 1], [100, 1, 3, 1, 2, 1], [300, null, 0, 0, "x"], null] } } });
  });
  const p = new Prices(new FileStore(join(mkdtempSync(join(tmpdir(), "rc-px-")), "s.json"))), now = Date.now() / 1000;
  assert.deepEqual(await p.history("pons", "1", undefined, now), []);
  const want = [[100, 1], [100, 2], [200, 4]];
  assert.deepEqual(await p.history("pons", "1", "0xpool", now), want);
  assert.deepEqual(await p.history("pons", "1", "0xpool", now), want);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /networks\/robinhood\/pools\/0xpool\/ohlcv\/minute\?aggregate=15&/);
  down = true;
  t.mock.method(Date, "now", () => (now + 400) * 1000);
  assert.deepEqual(await p.history("pons", "1", "0xpool", now), want);
  assert.equal(asked.length, 2);
});
