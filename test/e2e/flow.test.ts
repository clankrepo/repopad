import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createLaunchClient } from "@bankr/launch-sdk";
import { bankrPadAbi } from "../../server/abi.ts";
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
const post = async (path: string, cookie: string, body: Record<string, unknown>, origin = s.site) => {
  const r = await fetch(s.site + path, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ pad: "clanker", ...body }) });
  return { status: r.status, body: (await r.json()) as any };
};
const me = async (cookie: string) => (await (await fetch(`${s.site}/api/me`, { headers: { cookie } })).json()) as any;

// Goes first: Bankr refuses launches when its ETH price is old, and the other tests move the clock on by days.
test("launch, trade and collect on Bankr, where the first wallet works at once", { timeout: 150_000 }, async () => {
  const kit = { id: 503, login: "demo-kit", type: "User" };
  s.gh.addRepo(kit, "lens", 91);
  s.gh.say("demo-kit/lens", 1, kit, `@${s.gh.bot.login} launch LENS Tiny Lens on bankr\nwebsite: https://lens.dev`);
  await s.bot.tick();
  const coin = (await s.chain.get("bankr")!.coins()).find((c) => c.repoId === "91")!;
  assert.ok(coin, s.gh.replies("demo-kit/lens").join());
  assert.deepEqual([coin.pad, coin.name, coin.symbol, coin.repo, coin.fees], ["bankr", "Tiny Lens", "LENS", "demo-kit/lens", "0"]);
  assert.ok(coin.cap > 0.3 && coin.cap < 50, `start value ${coin.cap}`);
  assert.ok(s.gh.replies("demo-kit/lens")[0]!.includes(`https://bankr.bot/launches/${coin.token}`));
  const uri = await s.pub.readContract({ address: coin.token as `0x${string}`, abi: [{ type: "function", name: "tokenURI", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] }], functionName: "tokenURI" });
  assert.equal(uri, `${s.site}/meta/91/bankr`);
  assert.equal(((await (await fetch(uri)).json()) as any).external_url, "https://lens.dev/");

  await s.skip(60); // past the opening fee
  await s.trade(coin, "0.02", 5);
  const terms = await feesOf(coin.token as `0x${string}`);
  // of 0.1 ETH: 2%, less Bankr's 30%, then 90 to the owner and 10 to Repopad
  assert.ok(near(terms.owner, 126n * 10n ** 13n), `owner ${terms.owner}`);
  assert.ok(near(terms.treasury, 14n * 10n ** 13n), `treasury ${terms.treasury}`);

  const cookie = await signIn(kit), wallet = privateKeyToAccount(generatePrivateKey()).address;
  const set = await post("/api/payout", cookie, { address: wallet, pad: "bankr" });
  assert.deepEqual([set.body.payout?.current, set.body.payout?.pending], [wallet, null], JSON.stringify(set.body));
  await new Promise((r) => setTimeout(r, 10_500));
  const mine = (await me(cookie)).pads.find((x: any) => x.pad === "bankr");
  assert.equal(BigInt(mine.coins[0].fees), terms.owner);
  assert.equal((await post("/api/collect", cookie, { repoId: "91", pad: "bankr" })).status, 200);
  assert.equal(await s.pub.getBalance({ address: wallet }), terms.owner, "paid in ETH");
});

test("comment, launch, trade, sign in, wait, collect", { timeout: 150_000 }, async () => {
  s.gh.addRepo(ada, "fastdb", 73);
  s.gh.say("demo-ada/fastdb", 1, ada, `@${s.gh.bot.login} launch FASTDB\ndescription: Small and quick\nwebsite: https://fastdb.dev\nx: @fastdb`);
  const asset = "8c8ce705-e76c-4fd7-a082-3a2c3ab163cf";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  s.gh.assets.set(asset, png);
  s.gh.addRepo(ada, "toad", 75);
  s.gh.say("demo-ada/toad", 1, ada, `@${s.gh.bot.login} launch TOAD![image](https://github.com/user-attachments/assets/${asset})`);
  await s.bot.tick();
  const coin = (await s.chain.coins()).find((c) => c.repoId === "73")!;
  assert.ok(coin, s.gh.replies("demo-ada/fastdb").join());
  assert.equal(coin.symbol, "FASTDB");
  assert.match(coin.token, /cccc$/i);
  assert.ok(s.gh.replies("demo-ada/fastdb")[0]!.includes(coin.token));

  const meta = (await (await fetch(`${s.site}/meta/73`)).json()) as any;
  assert.equal(meta.external_link, "https://fastdb.dev/");
  assert.match(meta.description, /^Small and quick\. The coin of/);

  assert.deepEqual(meta.extensions, { website: "https://fastdb.dev/", twitter: "https://x.com/fastdb" });
  assert.match(meta.image, /\/u\/501$/);
  const toad = (await (await fetch(`${s.site}/meta/75`)).json()) as any;
  assert.equal(toad.image, `${s.site}/logo/75`);
  const logo = await fetch(toad.image);
  assert.equal(logo.headers.get("content-type"), "image/png");
  assert.equal(logo.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png);
  for (const id of ["73", "999"]) assert.equal((await fetch(`${s.site}/logo/${id}`)).status, 404);
  const listed = (await (await fetch(`${s.site}/api/coins`)).json()) as any[];
  assert.deepEqual(listed.filter((c) => c.pad === "clanker").map((c) => [c.symbol, c.logo]), [["TOAD", true], ["FASTDB", false]]);

  await s.skip(3600);
  await s.trade(coin, "1", 1);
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
  const mine = (await me(cookie)).pads.find((x: any) => x.pad === "clanker");
  assert.equal(mine.payout.current, wallet);
  const owed = BigInt(mine.coins.find((c: any) => c.repoId === "73").fees);
  assert.ok(owed > 0n);
  assert.equal((await post("/api/collect", other, { repoId: "73" })).status, 400);
  const paid = await post("/api/collect", cookie, { repoId: "73" });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(await s.pub.getBalance({ address: wallet }), owed);
});

test("the same on Pons, with its own wallet address", { timeout: 150_000 }, async () => {
  const lin = { id: 502, login: "demo-lin", type: "User" };
  const asset = "11111111-e76c-4fd7-a082-3a2c3ab163cf";
  s.gh.assets.set(asset, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  s.gh.addRepo(lin, "queue", 81);
  s.gh.say("demo-lin/queue", 1, lin, `@${s.gh.bot.login} launch QUEUE Tiny Queue on pons\n![x](https://github.com/user-attachments/assets/${asset})\ndescription: ${"d".repeat(200)}\nwebsite: https://queue.dev/${"q".repeat(180)}\nx: @queue\ntelegram: @queuechat`); // the longest it can get
  await s.bot.tick();
  const coin = (await s.chain.get("pons")!.coins()).find((c) => c.repoId === "81")!;
  assert.ok(coin, s.gh.replies("demo-lin/queue").join());
  assert.deepEqual([coin.pad, coin.name, coin.symbol, coin.repo], ["pons", "Tiny Queue", "QUEUE", "demo-lin/queue"]);
  assert.ok(coin.cap > 0.5 && coin.cap < 50, `start value ${coin.cap}`);
  assert.ok(s.gh.replies("demo-lin/queue")[0]!.includes(`https://ponsfamily.com/launchpad/${coin.token}`));
  assert.equal((await fetch(`${s.site}/logo/81`)).status, 200, "ready the moment Pons may ask for it");

  // one coin per repo across both, in either order
  s.gh.say("demo-lin/queue", 1, lin, `@${s.gh.bot.login} launch QUEUE`);
  await s.bot.tick();
  assert.match(s.gh.replies("demo-lin/queue")[1]!, /already has its coin/);
  assert.equal(await s.chain.get("clanker")!.isLaunched(81), false);

  await s.skip(60);
  await s.trade(coin, "1", 1);
  await s.sweep(coin.token as `0x${string}`);
  const wallet = privateKeyToAccount(generatePrivateKey()).address;
  const cookie = await signIn(lin);
  assert.equal((await post("/api/payout", cookie, { address: wallet })).status, 400, "no coins on Clanker");
  assert.equal((await post("/api/payout", cookie, { address: wallet, pad: "toString" })).status, 400);
  assert.equal((await post("/api/payout", cookie, { address: s.ponsPad, pad: "pons" })).status, 400);
  const set = await post("/api/payout", cookie, { address: wallet, pad: "pons" });
  assert.equal(set.body.payout?.pending, wallet, JSON.stringify(set.body));
  assert.equal((await s.chain.get("clanker")!.payoutOf(lin.id)).pending, null, "Base is untouched");
  await s.skip(86_400);
  await new Promise((r) => setTimeout(r, 10_500));
  const mine = (await me(cookie)).pads.find((x: any) => x.pad === "pons");
  assert.equal(mine.payout.current, wallet);
  const owed = BigInt(mine.coins[0].fees);
  assert.ok(owed > 15n * 10n ** 15n, `${owed}`); // 90% of 1.7% of 1 ETH
  assert.equal((await post("/api/collect", cookie, { repoId: "81", pad: "pons" })).status, 200);
  assert.equal(await s.ponsPub.getBalance({ address: wallet }), owed);
});

const near = (a: bigint, b: bigint) => a > b - b / 100n && a < b + b / 100n;
/** What Bankr's own ledger says each side is owed. */
async function feesOf(token: `0x${string}`) {
  const client = createLaunchClient({ chain: "base", rpcUrl: s.rpc, fork: true });
  const vault = await s.pub.readContract({ address: s.bankrPad, abi: bankrPadAbi, functionName: "vaultOf", args: [91n] });
  const [owner, treasury] = await Promise.all([vault, s.treasury].map((a) => client.fees.get(token, a)));
  return { owner: owner!.claimableQuote, treasury: treasury!.claimableQuote };
}
