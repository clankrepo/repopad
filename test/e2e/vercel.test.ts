// Runs the built Vercel function itself (npm run build:vercel) behind a small stand-in for Vercel's router.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { fakeRedis } from "../../demo/fake-redis.ts";
import { startStack } from "../../demo/stack.ts";

const OUT = new URL("../../.vercel/output/", import.meta.url);
const CRON = "c".repeat(40);
let s: Awaited<ReturnType<typeof startStack>>, redis: Awaited<ReturnType<typeof fakeRedis>>, server: Server, solana: Server, site: string;
const ada = { id: 501, login: "demo-ada", type: "User" };

before(async () => {
  [s, redis] = await Promise.all([startStack(), fakeRedis("redis-token")]);
  const load = async (n: number) => (await import(new URL(`functions/app.func/index.mjs?copy=${n}`, OUT).href)).default;
  const copies = [await load(1), await load(2)]; // two machines that share nothing but the database
  let n = 0;
  server = createServer((req, res) => {
    const path = new URL(req.url!, "http://x").pathname;
    const file = new URL("static" + (path === "/" ? "/index.html" : path), OUT);
    if (!/^\/(api|auth|meta|badge)\//.test(path)) {
      res.writeHead(existsSync(file) ? 200 : 404);
      return res.end(existsSync(file) ? readFileSync(file) : "");
    }
    copies[n++ % 2](req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  // a Solana where nothing exists yet
  solana = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(text).id, result: { context: { slot: 1 }, value: null } }));
  });
  await new Promise<void>((r) => solana.listen(0, "127.0.0.1", r));
  site = `http://localhost:${(server.address() as { port: number }).port}`;
  Object.assign(process.env, {
    PAD_ADDRESS: s.pad, BANKR_PAD_ADDRESS: s.bankrPad, BANKR_LAUNCHPAD_ID: String(s.launchpadId), BANKR_FORK: "1", PONS_PAD_ADDRESS: s.ponsPad, PONS_RPC_URL: s.ponsRpc, BOT_PRIVATE_KEY: s.botKey, BASE_RPC_URL: s.rpc, SITE_URL: site, SESSION_SECRET: "s".repeat(40),
    BOT_HANDLE: s.gh.bot.login, GITHUB_BOT_TOKEN: "bot-token", GITHUB_CLIENT_ID: "demo", GITHUB_CLIENT_SECRET: "demo-secret",
    GITHUB_API: s.gh.url, GITHUB_WEB: s.gh.url, AVATARS: s.gh.url, CRON_SECRET: CRON,
    SOLANA_BOT_KEY: JSON.stringify([...Keypair.generate().secretKey]), SOLANA_ADMIN: Keypair.generate().publicKey.toBase58(),
    SOLANA_TREASURY: Keypair.generate().publicKey.toBase58(), LAUNCHPAD_CONFIG: Keypair.generate().publicKey.toBase58(), SOLANA_RPC_URL: `http://127.0.0.1:${(solana.address() as { port: number }).port}`,
    KV_REST_API_URL: redis.url, KV_REST_API_TOKEN: "redis-token",
  });
}, { timeout: 90_000 });
after(() => { server?.closeAllConnections(); server?.close(); solana?.closeAllConnections(); solana?.close(); redis?.close(); s?.stop(); });

const cron = async (auth?: string) => {
  const r = await fetch(`${site}/api/cron`, { headers: auth ? { authorization: auth } : {} });
  return { status: r.status, body: (await r.json()) as any };
};

test("cron is private, never overlaps, and the site works across machines", { timeout: 120_000 }, async () => {
  for (const bad of [undefined, "Bearer ", "Bearer undefined", `Bearer ${CRON}x`]) assert.equal((await cron(bad)).status, 401);

  for (const [name, id, on] of [["fastdb", 73, ""], ["tinyqueue", 74, " on pons"], ["biglens", 75, " on bankr"]] as const) {
    s.gh.addRepo(ada, name, id);
    s.gh.say(`demo-ada/${name}`, 1, ada, `@${s.gh.bot.login} launch ${name.slice(0, 6)}${on}`);
  }
  const runs = await Promise.all([cron(`Bearer ${CRON}`), cron(`Bearer ${CRON}`)]);
  assert.deepEqual(runs.map((r) => r.status), [200, 200]);
  assert.deepEqual(runs.map((r) => r.body.ran).sort(), [false, true], "only one of two simultaneous runs works");
  for (const n of ["fastdb", "tinyqueue", "biglens"]) assert.equal(s.gh.replies(`demo-ada/${n}`).length, 1);
  assert.equal((await cron(`Bearer ${CRON}`)).body.ran, true, "the lock was released");

  assert.deepEqual(Object.keys(((await (await fetch(`${site}/api/config`)).json()) as any).pads), ["clanker", "bankr", "pons", "stonkfun", "pumpfun", "clankrepo"]);
  const r = await fetch(`${site}/api/coins`);
  assert.match(r.headers.get("cache-control")!, /s-maxage=10/);
  assert.equal(((await r.json()) as any[]).length, 3);
  assert.match(await (await fetch(site)).text(), /ClankRepo/);
  const drawn = await fetch(`${site}/badge/73.svg`);
  assert.deepEqual([drawn.status, drawn.headers.get("content-type")], [200, "image/svg+xml; charset=utf-8"]);
  assert.match(await drawn.text(), /\$FASTDB.* earned/);
  const page = (await (await fetch(`${site}/api/coin/73/clanker`)).json()) as any;
  assert.deepEqual([page.commits[0].title, page.releases.length, page.history], ["Fix the build", 1, []]);
  for (const p of ["/badge/9.svg", "/badge/73/pons.svg", "/api/coin/73/pons"]) assert.equal((await fetch(site + p)).status, 404, p);

  // sign-in starts on one machine and finishes on the other
  s.gh.signedIn = ada;
  const a = await fetch(`${site}/auth/login`, { redirect: "manual" });
  const back = (await fetch(a.headers.get("location")!, { redirect: "manual" })).headers.get("location")!;
  const c = await fetch(back, { redirect: "manual", headers: { cookie: a.headers.getSetCookie()[0]!.split(";")[0]! } });
  const cookie = c.headers.getSetCookie().find((x) => x.startsWith("session="))!.split(";")[0]!;
  const wallet = privateKeyToAccount(generatePrivateKey()).address;
  const ask = () => fetch(`${site}/api/payout`, {
    method: "POST", headers: { cookie, origin: site, "content-type": "application/json" }, body: JSON.stringify({ pad: "clanker", address: wallet }),
  });
  const twice = await Promise.all([ask(), ask()]);
  assert.deepEqual(twice.map((x) => x.status).sort(), [200, 429], "the one-a-minute limit holds across machines");
  assert.equal((await s.chain.get("clanker")!.payoutOf(ada.id)).pending, wallet);
});
