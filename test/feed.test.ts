import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Feed } from "../server/feed.ts";
import { GitHubError } from "../server/github.ts";
import { Logos } from "../server/logo.ts";
import { samples } from "../server/sample.ts";
import { FileStore } from "../server/store.ts";

const T = (n: number) => `0x${String(n).padStart(40, "0")}`;
const coin = (n: number) => ({ pad: "clanker", repoId: String(n), accountId: "9", repo: `ann/r${n}`, name: `r${n}`, symbol: `R${n}`, token: T(n), launchedAt: n, fees: "0", cap: 2.5 });
const MIN = 60_000;

async function setup(t: TestContext, n: number, dex: RequestListener) {
  const server = createServer(dex);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const asked: number[] = [];
  const gh = {
    fail: new Map<number, Error>(), hidden: new Set<number>(), weeks: [1, 2, 3] as number[] | null,
    async repoById(id: number) {
      asked.push(id);
      if (gh.fail.has(id)) throw gh.fail.get(id)!;
      return { full_name: `ann/new-${id}`, description: "d".repeat(500), language: "Go", stargazers_count: 4, pushed_at: "2026-12-01T00:00:00Z", private: gh.hidden.has(id) };
    },
    async news() { return { commits: [{ title: "x", at: "2026-12-01T00:00:00Z", url: "", by: "ann" }], releases: [] }; },
    async weeklyCommits() { return gh.weeks; },
  };
  const coins = Array.from({ length: n }, (_, i) => coin(i + 1));
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), "rc-feed-")), "s.json"));
  const feed = new Feed({ coins: async () => coins } as any, gh as any, store, new Logos(store), `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return { feed, gh, asked, coins, store };
}

test("a coin shows its repo's current name and activity, and the deepest market", async (t) => {
  const { feed } = await setup(t, 1, (_q, r) => r.end(JSON.stringify([
    { baseToken: { address: T(1) }, liquidity: { usd: 5 }, marketCap: 999 },
    { baseToken: { address: T(1) }, liquidity: { usd: 500 }, marketCap: 1234, priceChange: { h24: -3 }, volume: { h24: "junk" } },
    { baseToken: { address: T(7) }, marketCap: 1 }, null,
  ])));
  await feed.refresh();
  const [c] = await feed.list();
  assert.equal(c!.facts!.fullName, "ann/new-1");
  assert.equal(c!.facts!.description!.length, 200);
  assert.deepEqual(c!.facts!.weeks, [1, 2, 3]);
  assert.deepEqual(c!.market, { price: null, pool: undefined, usd: 1234, change24h: -3, volume24h: null });
});

test("each coin's price is asked for on its own network", async (t) => {
  const asked: string[] = [];
  const { feed, coins } = await setup(t, 3, (q, r) => { asked.push(q.url!); r.end("[]"); });
  coins[1]!.pad = "pons";
  await feed.list();
  assert.deepEqual(asked.sort(), [`/tokens/v1/base/${T(1)},${T(3)}`, `/tokens/v1/robinhood/${T(2)}`]);
});

test("commits stay out of the list, and earnings add up across collections", async (t) => {
  const { feed, coins } = await setup(t, 1, (_q, r) => r.end("[]")), c = coins[0]!;
  c.fees = "50";
  await feed.refresh();
  assert.equal("commits" in (await feed.list())[0]!.facts!, false);
  assert.equal((await feed.news("1")).commits.length, 1);
  assert.deepEqual(await feed.news("9"), { commits: [], releases: [] });
  c.fees = "80";
  assert.equal(await feed.earned(c as any), "80", "counts what came in since the last look");
  await feed.refresh();
  c.fees = "0"; // collected
  await feed.refresh();
  assert.equal(await feed.earned(c as any), "80");
  c.fees = "5";
  await feed.refresh();
  assert.equal(await feed.earned(c as any), "85");
});

test("prices being down leaves the on-chain value", async (t) => {
  const { feed } = await setup(t, 1, (_q, r) => { r.statusCode = 500; r.end("<html>"); });
  const [c] = await feed.list();
  assert.equal(c!.market, null);
  assert.equal(c!.cap, 2.5);
  assert.equal(c!.facts, null);
});

test("GitHub is asked again only when facts are old, or sooner while it is still counting", async (t) => {
  const { feed, gh, asked } = await setup(t, 1, (_q, r) => r.end("[]"));
  const now = Date.now();
  await feed.refresh(Infinity, now);
  await feed.refresh(Infinity, now + 5 * MIN);
  assert.equal(asked.length, 1);
  gh.weeks = null;
  await feed.refresh(Infinity, now + 31 * MIN);
  assert.deepEqual((await feed.list())[0]!.facts!.weeks, [1, 2, 3], "old numbers stay");
  gh.weeks = [9];
  await feed.refresh(Infinity, now + 33 * MIN);
  assert.deepEqual((await feed.list())[0]!.facts!.weeks, [9]);
});

test("deleted and private repos are marked and keep no details; an outage stops the run", async (t) => {
  const { feed, gh, asked } = await setup(t, 4, (_q, r) => r.end("[]"));
  gh.fail.set(1, new GitHubError(404, "gone")); gh.hidden.add(2); gh.fail.set(3, new GitHubError(503, "down"));
  t.mock.method(console, "error", () => {});
  await feed.refresh();
  const f = (await feed.list()).map((c) => c.facts);
  assert.deepEqual([Object.keys(f[0]!), Object.keys(f[1]!)], [["at", "gone"], ["at", "gone"]]);
  assert.deepEqual([f[2], f[3]], [null, null]);
  assert.deepEqual(asked, [1, 2, 3]);
});

test("one run looks at 25 repos at most and the next run takes the rest", async (t) => {
  const { feed, asked } = await setup(t, 50, (_q, r) => r.end("[]"));
  await feed.refresh();
  assert.equal(asked.length, 25);
  await feed.refresh();
  assert.equal(new Set(asked).size, 50);
});

test("preview coins are unmistakably examples", () => {
  for (const c of samples()) {
    assert.match(c.repo, /^example\//);
    assert.match(c.token, /^0x0+$/);
    assert.equal(c.facts!.weeks!.length, 52);
  }
});

test("a hidden coin is marked, and stays available to its own page", async (t) => {
  const { coins, store } = await setup(t, 2, (_q, r) => r.end("[]"));
  const feed = new Feed({ coins: async () => coins } as any, {} as any, store, new Logos(store), "http://127.0.0.1:1", " 2, 9");
  assert.deepEqual((await feed.list()).map((c) => [c.repoId, c.hidden]), [["1", undefined], ["2", true]]);
  // one launchpad's coin only
  const both = [coins[0]!, { ...coins[0]!, pad: "pumpfun" as const, token: "x" }];
  const one = new Feed({ coins: async () => both } as any, {} as any, store, new Logos(store), "http://127.0.0.1:1", "pumpfun:1");
  assert.deepEqual((await one.list()).map((c) => [c.pad, c.hidden]), [[both[0]!.pad, undefined], ["pumpfun", true]]);
});
