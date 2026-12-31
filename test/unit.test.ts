import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { concat, encodeAbiParameters, getContractAddress, keccak256 } from "viem";
import { FakeGitHub } from "../demo/fake-github.ts";
import { Bot, type Launcher } from "../server/bot.ts";
import type { Fund, LaunchOrder } from "../server/chain.ts";
import { parseCommand } from "../server/command.ts";
import { GitHub, GitHubError } from "../server/github.ts";
import { Launchpads } from "../server/launchpads.ts";
import { identify, Logos } from "../server/logo.ts";
import { brief } from "../server/log.ts";
import { mineSalt } from "../server/mine.ts";
import { describe, type PadId } from "../server/pads.ts";
import { open, seal } from "../server/session.ts";
import { FileStore } from "../server/store.ts";

const B = "clankrepo";
const p = (s: string) => parseCommand(s, B);

test("reads the command", () => {
  assert.deepEqual(p("@clankrepo launch FASTDB"), { kind: "launch", pad: "clanker", symbol: "FASTDB" });
  assert.deepEqual(p("Hi!\r\n  @ClankRepo  LAUNCH $fastdb  Fast DB \r\nthanks"), { kind: "launch", pad: "clanker", symbol: "FASTDB", name: "Fast DB" });
  assert.deepEqual(p('@clankrepo launch FAST "Fast DB"'), { kind: "launch", pad: "clanker", symbol: "FAST", name: "Fast DB" });
});
test("reads which launchpad to use, and asks when it isn't clear", () => {
  const pons = { kind: "launch", pad: "pons", symbol: "FASTDB" };
  for (const s of ["FASTDB on pons", "$fastdb ON Pons.", "on pons FASTDB", "FASTDB on ponsfamily.com", "FASTDB   on   pons  ", `FASTDB on pons ![x](${AT})`]) {
    const { image: _, ...got } = p(`@clankrepo launch ${s}`) as any;
    assert.deepEqual(got, pons, s);
  }
  for (const s of ["FASTDB on stonkfun", "on StonkFun.xyz FASTDB", "FASTDB on stonk.fun", "FASTDB on stonk", "FASTDB on stonk fun."]) {
    assert.deepEqual(p(`@clankrepo launch ${s}`), { ...pons, pad: "stonkfun" }, s);
  }
  for (const s of ["FASTDB on pump", "on pump.fun FASTDB", "$FASTDB on PumpFun!", "FASTDB on pump fun"]) assert.deepEqual(p(`@clankrepo launch ${s}`), { ...pons, pad: "pumpfun" }, s);
  for (const s of ["FASTDB on clankrepo", "on ClankRepo.xyz FASTDB", "$FASTDB on CLANKREPO!"]) assert.deepEqual(p(`@clankrepo launch ${s}`), { ...pons, pad: "clankrepo" }, s);
  for (const s of ["FASTDB on bankr", "on Bankr.bot FASTDB", "$FASTDB on BANKR!"]) assert.deepEqual(p(`@clankrepo launch ${s}`), { ...pons, pad: "bankr" }, s);
  assert.deepEqual(p('@clankrepo launch FASTDB "Fast DB" on pons'), { ...pons, name: "Fast DB" });
  assert.deepEqual(p("@clankrepo launch FASTDB Fast DB on clanker"), { ...pons, pad: "clanker", name: "Fast DB" });
  assert.deepEqual(p("@clankrepo launch FASTDB Always On"), { ...pons, pad: "clanker", name: "Always On" });
  for (const s of ["FASTDB pons", "FASTDB Pons", "FASTDB pump", "FASTDB pump.fun", "FASTDB on pumpswap", "PUMP on pump", "FASTDB via pons", "FASTDB Fast on pons please", "on pons", "PONS on pons", "FASTDB stonkfun", "FASTDB on solana", "FASTDB bankr", "FASTDB Fast on bankr please", "BNKR on bankr", "FASTDB on meteora", "FASTDB clankrepo", "CLANKREPO", "FASTDB Fast on stonk please", "STONK"]) {
    assert.equal(p(`@clankrepo launch ${s}`)?.kind, "invalid", s);
  }
});
test("a coin's description starts with the repo's own", () => {
  const end = "The coin of github.com/a/b, launched by the repo's owner.";
  for (const none of [undefined, null, " "]) assert.equal(describe("a/b", none), end);
  assert.equal(describe("a/b", "A fast\n database"), `A fast database. ${end}`);
  assert.equal(describe("a/b", "Really?"), `Really? ${end}`);
  assert.ok(describe("a/b", "x".repeat(999)).length < 270);
});
test("reads a description and links under the command", () => {
  const about = (s: string) => (p(`@clankrepo launch TOAD\n${s}`) as any).about;
  assert.deepEqual(about(`Description:  A  toad\n\n![x](${AT})\n- **Website:** toad.dev\nX: @toad_\ntelegram: https://t.me/toadchat/`),
    { description: "A toad", website: "https://toad.dev/", x: "https://x.com/toad_", telegram: "https://t.me/toadchat" });
  assert.deepEqual(about("twitter: https://twitter.com/toad?s=20\ntg: t.me/+AbCdEfGh12\nsite: <https://a.b.dev/x?y=1>"),
    { x: "https://x.com/toad", telegram: "https://t.me/+AbCdEfGh12", website: "https://a.b.dev/x?y=1" });
  assert.equal(about("x: https://x.com/i/communities/123").x, "https://x.com/i/communities/123");
  assert.equal(about("Thanks!\nThis is only a test: ignore it\nwebsite:"), undefined);
  assert.equal(about("> website: https://quoted.dev"), undefined);
  assert.equal((p("description: before\n@clankrepo launch TOAD") as any).about, undefined);
  for (const s of [
    "website: http://toad.dev", "website: javascript:alert(1)", "website: https://a@evil.dev", "website: soon", "website: https://127.0.0.1", "website: https://toad.dev:8080",
    `website: https://toad.dev/${"a".repeat(200)}`, "x: https://evil.dev/toad", "x: https://x.com/toad/status/1", "x: a b", "telegram: https://t.me.evil.dev/toad", "telegram: ab", `description: ${"a".repeat(201)}`,
  ]) assert.equal(p(`@clankrepo launch TOAD\n${s}`)?.kind, "invalid", s);
});
test("reads splits, bounties and stats", () => {
  const s = (t: string) => p(`@clankrepo ${t}`) as any;
  assert.deepEqual(s("split @ann 20% @Ben-2 10%"), { kind: "split", people: [{ login: "ann", percent: 20 }, { login: "Ben-2", percent: 10 }] });
  assert.deepEqual(s("split @ann 20%, @ben 10% and @cy: 5% on pump"), { kind: "split", pad: "pumpfun", people: [{ login: "ann", percent: 20 }, { login: "ben", percent: 10 }, { login: "cy", percent: 5 }] });
  assert.deepEqual(s("Split off"), { kind: "split", people: [] });
  for (const t of ["split", "split ann 20%", "split @ann 20", "split @ann 0%", "split @ann 1.5%", "split @ann 60% @ben 41%", "split @ann 5% @ANN 5%", "split 20% @ann", "split @-a 5%", `split ${Array.from({ length: 11 }, (_, i) => `@a${i} 1%`).join(" ")}`, "split @ann 20% on solana"]) assert.equal(s(t).kind, "invalid", t);
  assert.deepEqual(s("bounty 0.5 SOL"), { kind: "bounty", amount: 500_000_000n });
  assert.deepEqual(s("bounty 12sol on stonkfun"), { kind: "bounty", pad: "stonkfun", amount: 12_000_000_000n });
  assert.deepEqual(s("bounty 0.000000001 SOL"), { kind: "bounty", amount: 1n });
  assert.deepEqual(s("bounty cancel"), { kind: "bounty", amount: null });
  for (const t of ["bounty", "bounty 5", "bounty 0.5 ETH", "bounty -1 SOL", "bounty 1e3 SOL", "bounty .5 SOL", "bounty 1,5 SOL"]) assert.equal(s(t).kind, "invalid", t);
  assert.deepEqual([s("stats"), s("stats on pump"), s("STATS on bankr.")], [{ kind: "stats" }, { kind: "stats", pad: "pumpfun" }, { kind: "stats", pad: "bankr" }]);
  for (const t of ["statsx", "splitting @ann 5%", "bountyful"]) assert.equal(s(t), null, t);
  assert.deepEqual(s("launch TON pons fan on pons"), { kind: "launch", pad: "pons", symbol: "TON", name: "pons fan" }, "only the last place is taken off");
});
test("ignores talk about the command", () => {
  for (const s of [
    "", "launch FASTDB", "@clankrepo hello", "@clankrepo launcher X", "@clankrepo2 launch FASTDB",
    "try @clankrepo launch FASTDB", "> @clankrepo launch FASTDB", "```\n@clankrepo launch FASTDB\n```",
    "~~~~\n~~~\n@clankrepo launch FASTDB", "    @clankrepo launch FASTDB", "`@clankrepo launch FASTDB`",
    "<!-- \n@clankrepo launch FASTDB\n-->",
  ]) assert.equal(p(s), null, s);
});
test("refuses bad tickers and names", () => {
  for (const s of ["", "A", "TOOLONGTICKER", "FÄST", "USDC", "$eth", "OK [x](http://evil)", "OK @someone", `OK ${"a".repeat(33)}`]) {
    assert.equal(p(`@clankrepo launch ${s}`)?.kind, "invalid", s);
  }
});
const ASSET = "8c8ce705-e76c-4fd7-a082-3a2c3ab163cf", AT = `https://github.com/user-attachments/assets/${ASSET}`;
test("reads an attached picture, wherever GitHub puts it", () => {
  const want = { kind: "launch", pad: "clanker", symbol: "TOAD", image: ASSET };
  for (const s of [
    `TOAD![image](${AT})`, `TOAD ![image](${AT})`, `TOAD\n\n![my toad (1)](${AT} "x")`, `TOAD\r\n<img width="4" alt="Image" src="${AT}" />`,
    `TOAD ![a](https://evil.example/x.png) ![b](${AT})`,
  ]) assert.deepEqual(p(`@clankrepo launch ${s}`), want, s);
  assert.deepEqual(p(`@clankrepo launch TOAD The Toad ![image](${AT})`), { ...want, name: "The Toad" });
  assert.deepEqual(p(`![image](${AT})\n@clankrepo launch TOAD`), { kind: "launch", pad: "clanker", symbol: "TOAD" }, "a picture before the command isn't the logo");
  for (const u of ["https://evil.example/a.png", `${AT}/../x`, `https://github.com.evil.example/user-attachments/assets/${ASSET}`, `http://127.0.0.1/user-attachments/assets/${ASSET}`]) {
    assert.equal(p(`@clankrepo launch TOAD ![i](${u})`)?.kind, "invalid", u);
  }
});
test("hostile text is read quickly", () => {
  const t = Date.now();
  for (const x of ["![", "<img ", "![a](", "<img src=", "![a](b(", "<img src="]) p(`@clankrepo launch TOAD ${x.repeat(65_000 / x.length)}`);
  p(`@clankrepo launch TOAD <img ${" ".repeat(65_000)}`); p(`@clankrepo launch TOAD <img ${" src=".repeat(13_000)}>`);
  p(`@clankrepo launch TOAD${" ".repeat(65_000)}x on${" ".repeat(65_000)}x`); p(`@clankrepo launch TOAD ${"on ".repeat(21_000)}`);
  for (const x of ["@a 1% ", "@", " ", "on ", "1"]) for (const c of ["split", "bounty", "stats"]) p(`@clankrepo ${c} ${x.repeat(65_000 / x.length)}x`);
  for (const x of ["/", "?#", "a.", "- ", "* "]) for (const f of ["x: ", "website: ", "tg: t.me/", "description: ", ""]) p(`@clankrepo launch TOAD\n${f}${x.repeat(65_000 / x.length)}z`);
  assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
});
const png = (w: number, h: number) => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};
test("pictures are recognised by their bytes", () => {
  assert.deepEqual(identify(png(300, 200)), { type: "image/png", width: 300, height: 200 });
  const gif = Buffer.alloc(40); gif.write("GIF89a"); gif.writeUInt16LE(7, 6); gif.writeUInt16LE(9, 8);
  assert.deepEqual(identify(gif), { type: "image/gif", width: 7, height: 9 });
  const jpg = Buffer.alloc(60); // a comment segment, then the frame header
  jpg.set([0xff, 0xd8, 0xff, 0xfe, 0, 10], 0); jpg.set([0xff, 0xc2, 0, 17, 8, 1, 0, 2, 0], 14);
  assert.deepEqual(identify(jpg), { type: "image/jpeg", width: 512, height: 256 });
  const webp = Buffer.alloc(40); webp.write("RIFF"); webp.write("WEBPVP8X", 8); webp.writeUIntLE(99, 24, 3); webp.writeUIntLE(49, 27, 3);
  assert.deepEqual(identify(webp), { type: "image/webp", width: 100, height: 50 });
  for (const bad of ["<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", "<!doctype html><script>alert(1)</script>....", "", "\xff\xd8".padEnd(80, "\xff"), "\xff\xd8\xff\xe0".padEnd(80, "\0")]) {
    assert.equal(identify(Buffer.from(bad, "latin1")), null);
  }
});
test("sessions can't be forged, changed or outlived", () => {
  const s = seal("k", "session", { id: 1 }, 1000);
  assert.equal(open<{ id: number }>("k", "session", s)?.id, 1);
  assert.equal(open("k", "login", s), null);
  assert.equal(open("other", "session", s), null);
  assert.equal(open("k", "session", Buffer.from('{"id":2,"exp":9e15}').toString("base64url") + "." + s.split(".")[1]), null);
  assert.equal(open("k", "session", seal("k", "session", { id: 1 }, -1)), null);
  for (const x of [undefined, "", ".", "a", "a.b.c"]) assert.equal(open("k", "session", x), null);
});
test("mined salts match CREATE2 and end in cccc", async () => {
  const pad = "0x1111111111111111111111111111111111111111", dep = "0x2222222222222222222222222222222222222222";
  const hash = keccak256("0x1234");
  const { salt, token } = await mineSalt(pad, dep, hash);
  const scoped = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [pad, salt]));
  assert.equal(getContractAddress({ opcode: "CREATE2", from: dep, salt: scoped, bytecodeHash: hash }).toLowerCase(), token.toLowerCase());
  assert.equal(keccak256(concat(["0xff", dep, scoped, hash])).slice(-4), "cccc");
});

// ------------------------------------------------------------------ the bot against a pretend GitHub over HTTP
const ada = { id: 501, login: "ada", type: "User" };
const eve = { id: 666, login: "eve", type: "User" };
let funds: { id: PadId; fund: Fund }[] = [], gh: FakeGitHub, launched: Map<number, string>, ponsOff = false, calls: (LaunchOrder & { pad: PadId })[], failing: number, full: boolean, stateFile: string;
const chain: Launcher = {
  find: async (id) => (launched.has(id) ? { pad: calls.find((c) => c.repoId === id)?.pad ?? "clanker", token: launched.get(id)! } : null),
  launchesInLastDay: async (acc) => calls.filter((c) => c.accountId === acc).length,
  roomToday: async () => !full,
  funds: () => funds,
  isExtra: (pad, id) => pad === "bankr" && id === 104,
  get: (pad) => (pad === "pons" && ponsOff ? undefined : {
    launch: async (i) => {
      if (failing > 0) { failing--; throw new Error("rpc down"); }
      calls.push({ ...i, pad });
      launched.set(i.repoId, `0xTOKEN${i.repoId}`);
      return launched.get(i.repoId)!;
    },
  }),
};
const logos = () => new Logos(new FileStore(stateFile), { web: gh.url });
const newBot = () => new Bot(new GitHub(gh.url, "bot-token"), chain, new FileStore(stateFile), logos(), { handle: B, site: "http://site", avatars: "http://avatars" });
before(async () => { gh = await new FakeGitHub().listen(); });
after(() => gh.close());
beforeEach(() => {
  full = false; funds = []; gh.issues.clear();
  gh.repos.clear(); gh.comments = []; gh.threads = []; gh.openings.clear(); gh.editedNodes.clear(); gh.failReplies = 0;
  launched = new Map(); calls = []; failing = 0;
  stateFile = join(mkdtempSync(join(tmpdir(), "rc-test-")), "bot.json");
  gh.addRepo(ada, "db", 1);
});
const cmd = "@clankrepo launch FASTDB";

test("the owner launches once, and asking again returns the same coin", async () => {
  gh.say("ada/db", 1, ada, cmd);
  const bot = newBot();
  await bot.tick();
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0]!.name, calls[0]!.accountId], ["db", 501]);
  assert.match(gh.replies("ada/db")[0]!, /FASTDB is live/);
  assert.equal(gh.replies("ada/db").length, 1);
  gh.say("ada/db", 1, ada, "@clankrepo launch OTHER");
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.match(gh.replies("ada/db")[1]!, /already has its coin/);
});
test("the command also works as an issue's own text, once", async () => {
  gh.open("ada/db", 7, ada, cmd);
  const bot = newBot();
  await bot.tick();
  gh.say("ada/db", 7, eve, "@repocoin nice, hi @clankrepo");
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.equal(gh.replies("ada/db", 7).length, 1);
});
test("an edited or stranger's issue can't launch", async () => {
  gh.editedNodes.add(gh.open("ada/db", 7, ada, cmd).node_id);
  gh.open("ada/db", 8, eve, cmd);
  await newBot().tick();
  assert.equal(calls.length, 0);
  assert.match(gh.replies("ada/db", 7)[0]!, /edited/);
  assert.equal(gh.replies("ada/db", 8).length, 0);
});
test("strangers get silence", async () => {
  gh.say("ada/db", 1, eve, cmd);
  await newBot().tick();
  assert.equal(calls.length, 0);
  assert.equal(gh.replies("ada/db").length, 0);
});
test("a stranger's comment doesn't hide the owner's in the same thread", async () => {
  gh.say("ada/db", 1, eve, "@clankrepo launch EVIL");
  gh.say("ada/db", 1, ada, cmd);
  await newBot().tick();
  assert.deepEqual(calls.map((c) => c.symbol), ["FASTDB"]);
});
test("edited, app-posted, fork, archived, empty and org repos can't launch", async () => {
  // same-second edit: created_at and updated_at still match, only the edit history shows it
  gh.editedNodes.add(gh.say("ada/db", 1, ada, cmd).node_id);
  gh.say("ada/db", 2, ada, cmd, { performed_via_github_app: { id: 1 } });
  const org = { id: 40, login: "bigco", type: "Organization" };
  const cases: [string, object][] = [["f", { fork: true }], ["a", { archived: true }], ["e", {}]];
  gh.empty.add("ada/e");
  cases.forEach(([n, over], i) => { gh.addRepo(ada, n, 10 + i, over); gh.say(`ada/${n}`, 1, ada, cmd); });
  gh.addRepo(org, "app", 50);
  gh.say("bigco/app", 1, ada, cmd);
  gh.addRepo(ada, "secret", 51, { private: true });
  gh.say("ada/secret", 1, ada, cmd);
  await newBot().tick();
  assert.equal(calls.length, 0);
  assert.match(gh.replies("ada/db", 1)[0]!, /edited/);
  assert.match(gh.replies("ada/db", 2)[0]!, /posted by an app/);
  for (const [n] of cases) assert.equal(gh.replies(`ada/${n}`).length, 1, n);
  assert.equal(gh.replies("bigco/app").length, 0);
  assert.equal(gh.replies("ada/secret").length, 0);
});
test("a repo made a moment ago can launch, even while GitHub says its size is 0", async () => {
  gh.addRepo(ada, "fresh", 60, { created_at: new Date().toISOString(), size: 0 });
  gh.say("ada/fresh", 1, ada, cmd);
  await newBot().tick();
  assert.equal(calls.length, 1, gh.replies("ada/fresh").join());
});
test("retries after a failure, even across a restart", async () => {
  failing = 2;
  gh.say("ada/db", 1, ada, cmd);
  await newBot().tick();
  await newBot().tick();
  assert.equal(calls.length, 0);
  await newBot().tick();
  assert.equal(calls.length, 1);
});
test("if only the reply fails, it replies later without launching twice", async () => {
  gh.failReplies = 1;
  gh.say("ada/db", 1, ada, cmd);
  const bot = newBot();
  await bot.tick();
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.match(gh.replies("ada/db")[0]!, /0xTOKEN1/);
});
test("gives up politely after five failures", async () => {
  failing = 99;
  gh.say("ada/db", 1, ada, cmd);
  const bot = newBot();
  for (let i = 0; i < 8; i++) await bot.tick();
  assert.equal(failing, 94);
  assert.equal(gh.replies("ada/db").length, 1);
});
test("test mode acts in one repo only and marks its replies", async () => {
  gh.addRepo(ada, "other", 2);
  gh.say("ada/other", 1, ada, cmd);
  gh.say("ada/db", 1, ada, cmd);
  gh.say("ada/db", 1, ada, cmd);
  const bot = new Bot(new GitHub(gh.url, "bot-token"), chain, new FileStore(stateFile), logos(), { handle: B, site: "http://site", avatars: "http://avatars", testRepo: "Ada/DB" });
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.equal(gh.replies("ada/other").length, 0);
  assert.equal(gh.replies("ada/db").length, 2);
  for (const r of gh.replies("ada/db")) {
    assert.match(r, /^\*\*Test only/);
    assert.doesNotMatch(r, /0x|http/);
  }
});
test("one account can't use up everyone's launches", async () => {
  for (let i = 0; i < 5; i++) { gh.addRepo(ada, `r${i}`, 100 + i); gh.say(`ada/r${i}`, 1, ada, cmd); }
  await newBot().tick();
  assert.equal(calls.length, 3);
  assert.match(gh.replies("ada/r4")[0]!, /3 coins a day/);
  gh.say("ada/r3", 1, ada, `${cmd} on bankr`);
  gh.say("ada/r4", 1, ada, `${cmd} on bankr`);
  await newBot().tick();
  assert.deepEqual(calls.slice(3).map((c) => [c.pad, c.repoId]), [["bankr", 104]], "only the repo given an extra launch gets past it");
});
/** A launchpad that can share fees, holding 1 SOL of ada's. */
const purse = (owner: number | null = 501, id: PadId = "pumpfun") => {
  const log: unknown[] = [], open: any[] = [];
  let left = 1_000_000_000n;
  const fund: Fund = {
    ownerOf: async () => owner,
    split: async (_r, people) => { log.push(["split", people]); },
    reserve: async (repoId, issue, amount, by) => {
      const has = open.find((b) => b.issue === issue);
      if (has) return has.comment === by.comment ? { ok: true } : { ok: false, has: has.amount };
      if (amount > left) return { ok: false, short: String(left) };
      left -= amount;
      open.push({ repoId, issue, amount: String(amount), ...by, at: 0, repo: "ada/db", owner: 501 });
      return { ok: true };
    },
    cancel: async (_r, issue) => { const i = open.findIndex((b) => b.issue === issue); return i < 0 ? null : open.splice(i, 1)[0].amount; },
    award: async (_r, issue, to) => { log.push(["award", issue, to]); open.find((b) => b.issue === issue).to = to ?? "owner"; },
    lost: async (_r, issue, gone) => { log.push(["lost", issue, gone]); open.find((b) => b.issue === issue).lostSince = gone ? 1 : undefined; },
    announced: async (_r, issue) => { open.splice(open.findIndex((b) => b.issue === issue), 1); },
    bounties: async () => structuredClone(open),
  };
  funds.push({ id, fund });
  return { log, open };
};
const bob = { id: 777, login: "bob", type: "User" };
test("the owner shares fees by name, and mistakes change nothing", async () => {
  gh.people = [ada, bob, { id: 5, login: "bigco", type: "Organization" }];
  const { log } = purse();
  for (const [t, why] of [["@nobody 5%", /can't find a person called nobody/], ["@bigco 5%", /can't find a person/], ["@ada 5%", /leave yourself out/], ["bob 5%", /Try: `@clankrepo split/]] as const) {
    gh.say("ada/db", 1, ada, `@clankrepo split ${t}`);
    await newBot().tick();
    assert.match(gh.replies("ada/db").at(-1)!, why);
  }
  gh.say("ada/db", 1, eve, "@clankrepo split @eve 100%");
  gh.editedNodes.add(gh.say("ada/db", 1, ada, "@clankrepo split @eve 100%").node_id);
  await newBot().tick();
  assert.match(gh.replies("ada/db").at(-1)!, /edited/);
  assert.deepEqual(log, []);
  gh.say("ada/db", 1, ada, "@clankrepo split @BOB 25%");
  await newBot().tick();
  assert.deepEqual(log, [["split", [{ id: 777, login: "bob", percent: 25 }]]]);
  assert.match(gh.replies("ada/db").at(-1)!, /pump\.fun[^]*bob\]\(https:\/\/github\.com\/bob\): 25%[^]*You: 75%/);
});
test("sharing needs a coin on Solana that this account launched", async () => {
  const asks = async (t = "@clankrepo split @bob 5%") => { gh.say("ada/db", 1, ada, t); await newBot().tick(); return gh.replies("ada/db").at(-1)!; };
  gh.people = [bob];
  assert.match(await asks(), /doesn't have a coin/);
  const none = purse(null);
  launched.set(1, "0xT");
  assert.match(await asks(), /only works for coins on pump\.fun.*on Clanker/);
  funds = [];
  const other = purse(502); // the repo changed hands after its launch
  assert.match(await asks(), /Only the GitHub account that launched/);
  assert.match(await asks("@clankrepo bounty 0.1 SOL"), /Only the GitHub account that launched/);
  assert.deepEqual([none.log, other.log, other.open], [[], [], []]);
});
test("a bounty is set aside, and goes to the author of the merged pull request", async () => {
  const { log, open } = purse(), node = gh.open("ada/db", 7, ada, "Broken").node_id;
  gh.issues.set(node, { state: "OPEN", repoId: 1, closer: undefined });
  const say = async (t: string) => { gh.say("ada/db", 7, ada, t); await newBot().tick(); return gh.replies("ada/db", 7).at(-1)!; };
  assert.match(await say("@clankrepo bounty 0.001 SOL"), /at least 0\.01 SOL/);
  assert.match(await say("@clankrepo bounty 5 SOL"), /has 1 SOL of your own fees/);
  gh.failReplies = 1;
  gh.say("ada/db", 7, ada, "@clankrepo bounty 0.5 SOL");
  await newBot().tick(); await newBot().tick();
  assert.match(gh.replies("ada/db", 7).at(-1)!, /^\*\*0\.5 SOL bounty/, "a lost reply is sent again, without a second bounty");
  assert.match(await say("@clankrepo bounty 0.2 SOL"), /already has a bounty of 0\.5 SOL/);
  const pr = (over: object) => ({ number: 9, merged: true, repository: { databaseId: 1 }, author: { login: "bob", databaseId: 777 }, ...over });
  // closed by hand, by an unmerged or foreign pull request, or reopened: nobody is paid
  for (const [state, closer] of [["CLOSED", null], ["CLOSED", pr({ merged: false })], ["CLOSED", pr({ repository: { databaseId: 2 } })], ["OPEN", pr({})]] as const) {
    gh.issues.set(node, { state, repoId: 1, closer });
    await newBot().tick();
  }
  assert.deepEqual(log, []);
  // a commit from the pull request closed it; the reply fails once
  gh.issues.set(node, { state: "CLOSED", repoId: 1, closer: { associatedPullRequests: { nodes: [pr({})] } } });
  gh.failReplies = 1;
  await newBot().tick(); await newBot().tick(); await newBot().tick();
  assert.deepEqual(log, [["award", 7, { id: 777, login: "bob", pr: 9 }]], "paid once");
  assert.equal(gh.replies("ada/db", 7).filter((r) => /goes to @bob/.test(r)).length, 1);
  assert.deepEqual(open, []);
});
test("bounties go back when there's no other person to pay, and can be cancelled", async () => {
  const { log, open } = purse();
  for (const [n, author] of [[7, { login: "ada", databaseId: 501 }], [8, { login: "robot" }], [9, null]] as const) {
    const node = gh.open("ada/db", n, ada, "@clankrepo bounty 0.1 SOL").node_id;
    gh.issues.set(node, { state: "OPEN", repoId: 1, closer: undefined });
    await newBot().tick();
    gh.issues.set(node, { state: "CLOSED", repoId: 1, closer: { number: 3, merged: true, repository: { databaseId: 1 }, author } });
    await newBot().tick();
    assert.match(gh.replies("ada/db", n).at(-1)!, /went back to the repo's owner/);
  }
  assert.deepEqual(log.map((x: any) => x[2]), [null, null, null]);
  const node = gh.open("ada/db", 10, ada, "@clankrepo bounty 0.1 SOL").node_id;
  gh.issues.set(node, { state: "OPEN", repoId: 1, closer: undefined });
  await newBot().tick();
  gh.issues.set(node, null); // hidden for a while
  await newBot().tick();
  gh.issues.set(node, { state: "OPEN", repoId: 1, closer: undefined });
  await newBot().tick();
  assert.deepEqual(log.slice(3), [["lost", 10, true], ["lost", 10, false]]);
  gh.say("ada/db", 10, eve, "@clankrepo bounty cancel");
  await newBot().tick();
  assert.equal(open.length, 1);
  gh.say("ada/db", 10, ada, "@clankrepo bounty cancel");
  await newBot().tick();
  assert.match(gh.replies("ada/db", 10).at(-1)!, /cancelled\. 0\.1 SOL is back/);
});
test("with two Solana coins, a bounty asks which one pays", async () => {
  const a = purse(), b = purse(501, "stonkfun");
  gh.open("ada/db", 7, ada, "@clankrepo bounty 0.5 SOL");
  await newBot().tick();
  assert.match(gh.replies("ada/db", 7)[0]!, /Say which one pays: `@clankrepo bounty 0\.5 SOL on pump`/);
  gh.say("ada/db", 7, ada, "@clankrepo bounty 0.5 SOL on stonkfun");
  await newBot().tick();
  assert.deepEqual([a.open.length, b.open.length], [0, 1]);
});
test("anyone can ask for stats, but not too often", async () => {
  const store = new FileStore(stateFile), coin = (over: object) => ({ pad: "pumpfun", repoId: "1", symbol: "FASTDB", fees: "0", uncollected: "250000000", cap: 30, market: { price: 0.00000412, usd: 4120, change24h: 12.34, volume24h: 900 }, ...over });
  const bot = new Bot(new GitHub(gh.url, "bot-token"), chain, store, logos(), { handle: B, site: "http://site", avatars: "http://avatars", coins: async () => [coin({}), coin({ pad: "bankr", hidden: true }), coin({ repoId: "2" })] as any });
  gh.say("ada/db", 1, eve, "@clankrepo stats");
  gh.say("ada/db", 1, eve, "@clankrepo stats");
  await bot.tick();
  assert.equal(gh.replies("ada/db").length, 1);
  assert.match(gh.replies("ada/db")[0]!, /\$FASTDB on pump\.fun\]\(http:\/\/site\/#\/coin\/1\/pumpfun\) \| \$0\.00000412 \| \$4\.1K \| \+12\.3% \| \$900 \| 0\.25 SOL \|$/);
});
test("the attached picture is copied and becomes the logo", async () => {
  gh.addRepo(ada, "db", 1); gh.assets.set(ASSET, png(64, 64));
  gh.say("ada/db", 1, ada, `${cmd}![image](${AT})`);
  await newBot().tick();
  gh.assets.clear();
  assert.equal(calls.length, 1);
  assert.deepEqual([...(await logos().ids())], ["1"]);
  assert.deepEqual(await logos().get("1"), { type: "image/png", bytes: png(64, 64) });
  const hidden = new Logos(new FileStore(stateFile), { hidden: "5, 1" });
  assert.equal(await hidden.get("1"), null);
  assert.equal((await hidden.ids()).size, 0);
});
test("a picture that can't be used stops the launch and says why", async () => {
  const bad: [Buffer | null, RegExp][] = [
    [null, /couldn't open/], [Buffer.from("<svg><script>alert(1)</script></svg>".repeat(3)), /PNG, JPG/],
    [Buffer.concat([png(9, 9), Buffer.alloc(2_000_000)]), /under 2 MB/], [png(50_000, 50_000), /4096/],
  ];
  for (const [i, [file, why]] of bad.entries()) {
    gh.assets.clear(); if (file) gh.assets.set(ASSET, file);
    gh.addRepo(ada, `p${i}`, 50 + i); gh.say(`ada/p${i}`, 1, ada, `${cmd} ![image](${AT})`);
    await newBot().tick();
    assert.match(gh.replies(`ada/p${i}`).join(), why);
  }
  assert.equal(calls.length, 0);
  assert.equal((await logos().ids()).size, 0);
});
test("a failed launch's picture isn't left on a later one without a picture", async () => {
  gh.addRepo(ada, "db", 1); gh.assets.set(ASSET, png(64, 64));
  await logos().set(1, ASSET);
  gh.say("ada/db", 1, ada, cmd);
  await newBot().tick();
  assert.equal(calls.length, 1);
  assert.equal(await logos().get("1"), null);
});
test("the bot's account can launch from its own repo, but nothing said before this existed counts", async () => {
  gh.addRepo(gh.bot, "mine", 1); gh.addRepo(gh.bot, "later", 2); gh.addRepo(gh.bot, "quiet", 3, { private: true });
  const old = new Date(Date.now() - 5 * 60_000).toISOString();
  gh.say("ClankRepo/mine", 1, gh.bot, "@clankrepo launch OLD", { created_at: old });
  await newBot().tick();
  await newBot().tick();
  assert.equal(calls.length, 0);
  await new Promise((r) => setTimeout(r, 1100)); // GitHub's times have one-second steps
  gh.say("ClankRepo/mine", 1, gh.bot, "@clankrepo launch COOLCAT Cool Cat");
  gh.say("ClankRepo/later", 1, eve, "@clankrepo launch EVIL");
  gh.say("ClankRepo/quiet", 1, gh.bot, "@clankrepo launch SECRET");
  for (let i = 0; i < 3; i++) await newBot().tick();
  assert.deepEqual(calls.map((c) => [c.symbol, c.name]), [["COOLCAT", "Cool Cat"]]);
  assert.equal(gh.comments.filter((c) => c.repo === "ClankRepo/mine" && /is live/.test(c.body)).length, 1);
});
test("details reach the launch, and a failed launch's don't stay", async () => {
  const saved = async () => JSON.parse((await new FileStore(stateFile).read("about")) ?? "{}");
  gh.say("ada/db", 1, ada, "@clankrepo launch FASTDB on pons\ndescription: Quick\nx: @fast");
  failing = 9;
  await newBot().tick();
  assert.deepEqual(await saved(), { 1: { description: "Quick", x: "https://x.com/fast" } });
  failing = 0;
  await newBot().tick();
  assert.equal(calls[0]!.description, "Quick. The coin of github.com/ada/db, launched by the repo's owner. https://x.com/fast");
  gh.addRepo(ada, "two", 2);
  await (await import("../server/about.ts")).saveAbout(new FileStore(stateFile), 2, { x: "https://x.com/old" });
  gh.say("ada/two", 1, ada, "@clankrepo launch TWO");
  await newBot().tick();
  assert.deepEqual((await saved())[2], {});
});
test("on pons goes to Pons, with a full logo address, and says so", async () => {
  gh.addRepo(ada, "db", 1); gh.assets.set(ASSET, png(64, 64)); gh.addRepo(ada, "two", 2);
  gh.say("ada/db", 1, ada, `@clankrepo launch FASTDB on pons\n![x](${AT})`);
  gh.say("ada/two", 1, ada, "@clankrepo launch TWO on pons");
  await newBot().tick();
  assert.deepEqual(calls.map((c) => [c.pad, c.name, c.logo]), [["pons", "db", "http://site/logo/1"], ["pons", "two", "http://avatars/u/501"]]);
  assert.match(gh.replies("ada/db")[0]!, /live on Pons, on Robinhood Chain.*ponsfamily\.com\/launchpad\/0xTOKEN1/);
  gh.say("ada/db", 1, ada, "@clankrepo launch AGAIN");
  await newBot().tick();
  assert.equal(calls.length, 2, "one coin per repo, whichever launchpad");
  assert.match(gh.replies("ada/db")[1]!, /already has its coin: https:\/\/ponsfamily/);
});
test("before Pons is switched on, asking for it launches nothing", async (t) => {
  gh.addRepo(ada, "db", 1);
  ponsOff = true;
  t.after(() => { ponsOff = false; });
  gh.say("ada/db", 1, ada, "@clankrepo launch FASTDB on pons");
  await newBot().tick();
  assert.equal(calls.length, 0);
  assert.match(gh.replies("ada/db")[0]!, /Pons isn't open yet/);
});
test("rules span both launchpads, and one network being down is never read as empty", async () => {
  const pad = (id: PadId, used: number, limit: number, ids: number[]) => ({
    id, down: false,
    async ok<T>(v: T) { if (this.down) throw new Error("down"); return v; },
    coins() { return this.ok(ids.map((n) => ({ pad: id, repoId: String(n), launchedAt: n }) as any)); },
    isLaunched(n: number) { return this.ok(ids.includes(n)); },
    tokenOf(n: number) { return this.ok(`0x${n}` as const); },
    launchesInLastDay() { return this.ok(ids.length); },
    today() { return this.ok({ used, limit }); },
  });
  const a = pad("clanker", 1, 2, [1, 3]), b = pad("pons", 1, 2, [2]);
  const both = new Launchpads([a, b]);
  assert.deepEqual((await both.coins()).map((c) => c.repoId), ["3", "2", "1"]);
  assert.deepEqual(await both.find(2), { pad: "pons", token: "0x2" });
  assert.equal(await both.find(9), null);
  assert.equal(await both.launchesInLastDay(5), 3);
  assert.equal(await both.roomToday("pons"), false, "1 + 1 of 2 shared launches are used");
  assert.equal(await new Launchpads([pad("clanker", 1, 2, []), pad("pons", 0, 2, [])]).roomToday("pons"), true);
  assert.equal(await new Launchpads([pad("clanker", 0, 5, []), pad("pons", 2, 2, [])]).roomToday("pons"), false);
  assert.equal(await new Launchpads([pad("clanker", 0, 2, []), pad("pons", 0, 0, [])]).roomToday("pons"), false, "paused");
  const again = new Launchpads([a, b], "clanker:3, pons:1");
  assert.equal(await again.find(3), null, "a mistake set aside doesn't block its repo");
  assert.equal((await again.find(1))?.pad, "clanker", "only on the launchpad it names");
  assert.deepEqual([(await again.coins()).map((c) => c.repoId), (await again.coins(true)).length], [["2", "1"], 3]);
  assert.equal(await again.launchesInLastDay(5), 3, "it still counts towards the day");
  const more = new Launchpads([a, b], "", "pons:1 pons:2");
  assert.equal(await more.find(1, "pons"), null, "an extra launch is allowed where it was given");
  assert.equal((await more.find(1, "clanker"))?.pad, "clanker");
  assert.equal((await more.find(1))?.pad, "clanker");
  assert.equal((await more.find(2, "pons"))?.pad, "pons", "but only once");
  b.down = true;
  assert.deepEqual((await both.coins()).map((c) => c.repoId), ["3", "2", "1"], "pages keep the last known coins");
  await assert.rejects(both.find(9));
  await assert.rejects(both.launchesInLastDay(5));
  await assert.rejects(both.roomToday("clanker"));
  a.down = true;
  await assert.rejects(new Launchpads([a, b]).coins());
});
test("a full day gets a clear answer, and a new command works the next day", async () => {
  gh.addRepo(ada, "db", 1);
  gh.say("ada/db", 1, ada, cmd);
  full = true;
  await newBot().tick();
  await newBot().tick();
  assert.equal(calls.length, 0);
  assert.equal(gh.replies("ada/db").length, 1);
  assert.match(gh.replies("ada/db")[0]!, /00:00 UTC/);
  full = false;
  gh.say("ada/db", 1, ada, cmd);
  await newBot().tick();
  assert.equal(calls.length, 1);
});
test("a deleted repo is dropped, and doesn't block others", async () => {
  gh.say("ada/db", 1, ada, cmd);
  gh.addRepo(ada, "ok", 5);
  gh.say("ada/ok", 1, ada, cmd);
  const real = GitHub.prototype.opening;
  let asked = 0;
  GitHub.prototype.opening = async function (repo, issue) {
    if (repo === "ada/db") { asked++; throw new GitHubError(404, "gone"); }
    return real.call(this, repo, issue);
  };
  try {
    const bot = newBot();
    await bot.tick(); await bot.tick(); await bot.tick();
  } finally { GitHub.prototype.opening = real; }
  assert.equal(asked, 1);
  assert.deepEqual(calls.map((c) => c.accountId), [501]);
});
test("logs never show the RPC address", () => {
  assert.equal(brief(new Error("HTTP request failed.\nURL: https://rpc.example/SECRET")), "HTTP request failed.");
  assert.doesNotMatch(brief(new Error("bad https://rpc.example/SECRET x")), /SECRET/);
});
