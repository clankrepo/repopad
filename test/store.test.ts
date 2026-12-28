import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fakeRedis } from "../demo/fake-redis.ts";
import { FileStore, RedisStore, type Store } from "../server/store.ts";

let redis: Awaited<ReturnType<typeof fakeRedis>>;
before(async () => { redis = await fakeRedis("t"); });
after(() => redis.close());
const stores: [string, () => Store][] = [
  ["file", () => new FileStore(join(mkdtempSync(join(tmpdir(), "rc-store-")), "s.json"))],
  ["redis", () => new RedisStore(redis.url, "t")],
];
for (const [name, make] of stores) test(`${name} store: values, once and locks`, async () => {
  const s = make();
  assert.equal(await s.read("x"), null);
  await s.write("x", "1"); await s.write("y", "2");
  assert.deepEqual([await s.read("x"), await s.read("y")], ["1", "2"]);

  assert.deepEqual([await s.once("a", 100), await s.once("a", 100), await s.once("b", 100)], [true, false, true]);
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(await s.once("a", 100), true);

  const won = (await Promise.all(Array.from({ length: 10 }, () => s.lock("L", 5_000, 0)))).filter(Boolean);
  assert.equal(won.length, 1);
  const waiting = s.lock("L", 5_000, 3_000);
  await won[0]!();
  const second = await waiting;
  assert.ok(second, "a waiter gets the lock once it's free");
  await second();

  // a holder that outlived its lock must not free the next one's
  const slow = await s.lock("M", 50, 0);
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(await s.lock("M", 5_000, 0));
  await slow!();
  assert.equal(await s.lock("M", 5_000, 0), null);
});
test("a wrong Redis token is an error, not an empty database", async () => {
  await assert.rejects(new RedisStore(redis.url, "bad").read("x"), /WRONGPASS/);
});
