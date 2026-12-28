import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startStack } from "../../demo/stack.ts";
import { Watcher } from "../../server/watcher.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let s: Awaited<ReturnType<typeof startStack>>;
const ada = { id: 501, login: "demo-ada", type: "User" };
const eve = { id: 666, login: "demo-eve", type: "User" };
before(async () => { s = await startStack(); }, { timeout: 90_000 });
after(() => s?.stop());

/** Signs in through the pretend GitHub like a browser would, and returns the session cookie. */
async function signIn(user: typeof ada) {
  s.gh.signedIn = user;
  const a = await fetch(`${s.site}/auth/login`, { redirect: "manual" });
  const login = a.headers.getSetCookie()[0]!.split(";")[0]!;
  const b = await fetch(a.headers.get("location")!, { redirect: "manual" });
  const back = b.headers.get("location")!;
  const stolen = await fetch(back, { redirect: "manual" });
  assert.ok(!stolen.headers.getSetCookie().some((c) => c.startsWith("session=")), "a callback without the login cookie is refused");
  const c = await fetch(back, { redirect: "manual", headers: { cookie: login } });
  return c.headers.getSetCookie().find((x) => x.startsWith("session="))!.split(";")[0]!;
}
const post = async (path: string, cookie: string, body: object, origin = s.site) => {
  const r = await fetch(s.site + path, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const me = async (cookie: string) => (await (await fetch(`${s.site}/api/me`, { headers: { cookie } })).json()) as any;

test("comment, launch, trade, sign in, wait, collect", { timeout: 150_000 }, async () => {
  s.gh.addRepo(ada, "fastdb", 73);
  s.gh.say("demo-ada/fastdb", 1, ada, `@${s.gh.bot.login} launch FASTDB`);
  await s.bot.tick();
  const [coin] = await s.chain.coins();
  assert.ok(coin, s.gh.replies("demo-ada/fastdb").join());
  assert.equal(coin.symbol, "FASTDB");
  assert.match(coin.token, /cccc$/i);
  assert.ok(s.gh.replies("demo-ada/fastdb")[0]!.includes(coin.token));

  const meta = (await (await fetch(`${s.site}/meta/73`)).json()) as any;
  assert.equal(meta.external_link, "https://github.com/demo-ada/fastdb");

  await s.skip(3600);
  await s.trade(coin.token, "1", 1);
  const startBlock = await s.pub.getBlockNumber();
  const wallet = privateKeyToAccount(generatePrivateKey()).address;
  const cookie = await signIn(ada);
  const other = await signIn(eve);

  assert.equal((await post("/api/payout", "", { address: wallet })).status, 401);
  assert.equal((await post("/api/payout", cookie, { address: wallet }, "https://evil.example")).status, 403);
  assert.equal((await post("/api/payout", other, { address: wallet })).status, 400, "no coins, no payout");
  assert.equal((await post("/api/payout", cookie, { address: "0x123" })).status, 400);
  assert.equal((await post("/api/payout", cookie, { address: coin.token })).status, 400);
  const set = await post("/api/payout", cookie, { address: wallet });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.payout.pending, wallet);
  assert.equal((await post("/api/payout", cookie, { address: wallet })).status, 429);
  assert.equal((await post("/api/collect", cookie, { repoId: "73" })).status, 400, "still waiting");

  const sent: string[] = [];
  const problems: string[] = [];
  const stateFile = join(mkdtempSync(join(tmpdir(), "rc-watch-")), "w.json");
  await new Watcher({ client: s.pub as any, pad: s.pad, startBlock, stateFile, send: async (t) => sent.push(t), log: (t) => problems.push(t) }).tick();
  assert.deepEqual(problems, []);
  assert.ok(sent[0]!.includes(wallet) && sent[0]!.includes("demo-ada/fastdb") && /First payout/.test(sent[0]!), sent[0]);

  await s.skip(86_400);
  await new Promise((r) => setTimeout(r, 10_500)); // the site's coin cache
  const mine = await me(cookie);
  assert.equal(mine.payout.current, wallet);
  const owed = BigInt(mine.coins[0].feesWei);
  assert.ok(owed > 0n);
  assert.equal((await post("/api/collect", other, { repoId: "73" })).status, 400);
  const paid = await post("/api/collect", cookie, { repoId: "73" });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(await s.pub.getBalance({ address: wallet }), owed);
});
