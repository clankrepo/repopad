import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { concat, encodeAbiParameters, getContractAddress, keccak256 } from "viem";
import { FakeGitHub } from "../demo/fake-github.ts";
import { Bot, type Launcher } from "../server/bot.ts";
import { parseCommand } from "../server/command.ts";
import { GitHub, GitHubError } from "../server/github.ts";
import { brief } from "../server/log.ts";
import { mineSalt } from "../server/mine.ts";
import { open, seal } from "../server/session.ts";
import { FileStore } from "../server/store.ts";

const B = "clankrepo";
const p = (s: string) => parseCommand(s, B);

test("reads the command", () => {
  assert.deepEqual(p("@clankrepo launch FASTDB"), { kind: "launch", symbol: "FASTDB" });
  assert.deepEqual(p("Hi!\r\n  @ClankRepo  LAUNCH $fastdb  Fast DB \r\nthanks"), { kind: "launch", symbol: "FASTDB", name: "Fast DB" });
  assert.deepEqual(p('@clankrepo launch FAST "Fast DB"'), { kind: "launch", symbol: "FAST", name: "Fast DB" });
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
let gh: FakeGitHub, launched: Map<number, string>, calls: { symbol: string; name: string; accountId: number }[], failing: number, full: boolean, stateFile: string;
const chain: Launcher = {
  isLaunched: async (id) => launched.has(id),
  tokenOf: async (id) => launched.get(id)!,
  launchesInLastDay: async (acc) => calls.filter((c) => c.accountId === acc).length,
  roomToday: async () => !full,
  launch: async (i) => {
    if (failing > 0) { failing--; throw new Error("rpc down"); }
    calls.push(i);
    launched.set(i.repoId, `0xTOKEN${i.repoId}`);
    return launched.get(i.repoId)!;
  },
};
const newBot = () => new Bot(new GitHub(gh.url, "bot-token"), chain, new FileStore(stateFile), { handle: B, site: "http://site" });
before(async () => { gh = await new FakeGitHub().listen(); });
after(() => gh.close());
beforeEach(() => {
  full = false;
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
test("edited, app-posted, fork, archived, empty, new and org repos can't launch", async () => {
  // same-second edit: created_at and updated_at still match, only the edit history shows it
  gh.editedNodes.add(gh.say("ada/db", 1, ada, cmd).node_id);
  gh.say("ada/db", 2, ada, cmd, { performed_via_github_app: { id: 1 } });
  const org = { id: 40, login: "bigco", type: "Organization" };
  const cases: [string, object][] = [["f", { fork: true }], ["a", { archived: true }], ["e", { size: 0 }], ["n", { created_at: new Date().toISOString() }]];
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
  const bot = new Bot(new GitHub(gh.url, "bot-token"), chain, new FileStore(stateFile), { handle: B, site: "http://site", testRepo: "Ada/DB" });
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
