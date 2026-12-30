import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { Telegram } from "../server/telegram.ts";
import { Watcher } from "../server/watcher.ts";

const ZERO = "0x0000000000000000000000000000000000000000";
const TO = "0x1111111111111111111111111111111111111111", CUR = "0x2222222222222222222222222222222222222222";
let head: bigint, events: any[], sent: string[], sendFails: number, down: boolean, now: number, current: string, stateFile: string;
beforeEach(() => {
  head = 100n; events = []; sent = []; sendFails = 0; down = false; now = 1e12; current = ZERO;
  stateFile = join(mkdtempSync(join(tmpdir(), "rc-watch-")), "w.json");
});
const make = () => new Watcher({
  client: {
    getBlockNumber: async () => { if (down) throw new Error("down"); return head; },
    getContractEvents: async (q: any) => events.filter((e) => e.block >= q.fromBlock && e.block <= q.toBlock),
    readContract: async (q: any) => q.functionName === "payoutOf" ? [current, TO, 5n]
      : [[{ accountId: 7n, repo: "ada/db" }, { accountId: 8n, repo: "eve/x" }], [10n ** 18n, 5n * 10n ** 18n]],
  } as any,
  pad: CUR, startBlock: 1n, stateFile, now: () => now,
  send: async (t) => { if (sendFails > 0) { sendFails--; throw new Error("no"); } sent.push(t); },
});
const ev = (eventName: string, args: object, block = 50n) => events.push({ eventName, args, block, transactionHash: "0xabc" });
const alerts = () => sent.filter((s) => !s.includes("once a day"));

test("payout requests say who, how much, where and until when", async () => {
  ev("PayoutRequested", { accountId: 7n, to: TO, readyAt: 1_800_000_000n });
  const w = make();
  await w.tick(); await w.tick();
  assert.equal(alerts().length, 1);
  for (const part of ["First payout wallet", "ada/db", "Fees waiting: 1 ETH", TO, "2027-01-15 08:00 UTC", "cancelPayout(7)"]) assert.ok(sent[0]!.includes(part), part);
  assert.ok(!sent[0]!.includes("eve/x"));
  current = CUR;
  ev("PayoutRequested", { accountId: 7n, to: TO, readyAt: 1_800_000_000n }, 101n);
  head = 101n;
  await w.tick();
  assert.match(alerts()[1]!, /CHANGE requested/);
});
test("admin changes alert; launches and payments don't", async () => {
  ev("BotChanged", { bot: TO }); ev("DailyLimitChanged", { limit: 9 });
  ev("OwnershipTransferStarted", { previousOwner: CUR, newOwner: TO }); ev("OwnershipTransferred", { previousOwner: CUR, newOwner: TO });
  ev("Launched", {}); ev("Paid", {}); ev("PayoutChanged", {});
  await make().tick();
  assert.equal(alerts().length, 4);
});
test("a failed send is retried, also after a restart", async () => {
  ev("BotChanged", { bot: TO });
  sendFails = 1;
  await make().tick();
  assert.equal(alerts().length, 0);
  await make().tick();
  assert.equal(alerts().length, 1);
  await make().tick();
  assert.equal(alerts().length, 1);
});
test("reads long gaps in full", async () => {
  head = 9_001n;
  ev("BotChanged", { bot: TO }, 1n); ev("BotChanged", { bot: TO }, 2_000n); ev("BotChanged", { bot: TO }, 2_001n); ev("BotChanged", { bot: TO }, 9_001n);
  await make().tick();
  assert.equal(alerts().length, 4);
});
test("warns once when blind, says when it recovers, and says hello daily", async () => {
  const w = make();
  await w.tick();
  assert.equal(sent.length, 1);
  down = true;
  now += 5 * 60_000; await w.tick();
  assert.equal(sent.length, 1);
  now += 6 * 60_000; await w.tick(); await w.tick();
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /10 minutes/);
  down = false; await w.tick();
  assert.match(sent[2]!, /Watching Base again/);
  now += 86_400_000; await w.tick();
  assert.match(sent[3]!, /once a day/);
});
test("Telegram errors never reveal the token", async () => {
  const s = createServer((_, r) => { r.writeHead(401); r.end('{"ok":false,"description":"Unauthorized"}'); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await assert.rejects(new Telegram("SECRET", "1", `http://127.0.0.1:${port}`).send("x"), (e: Error) => /Unauthorized/.test(e.message) && !/SECRET/.test(String(e.stack)));
  s.closeAllConnections(); s.close();
  await assert.rejects(new Telegram("SECRET", "1", "http://127.0.0.1:1").send("x"), (e: Error) => /can't be reached/.test(e.message) && !/SECRET/.test(String(e.stack)));
});
