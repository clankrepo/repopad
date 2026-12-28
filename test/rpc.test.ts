import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createPublicClient } from "viem";
import { rpc } from "../server/rpc.ts";

const node = async (t: { after(f: () => void): void }, answer: (r: any) => [number, string]) => {
  const n = { url: "", hits: 0 };
  const s = createServer(async (q, r) => {
    let b = ""; for await (const c of q) b += c;
    n.hits++;
    const [status, text] = answer(JSON.parse(b));
    r.writeHead(status, { "content-type": status === 200 ? "application/json" : "text/html" }).end(text);
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  n.url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return n;
};
const good = (r: any): [number, string] => [200, JSON.stringify({ jsonrpc: "2.0", id: r.id, result: "0x2a" })];

test("a refusing node is skipped for the next one", async (t) => {
  const bad = await node(t, () => [403, "<html>Just a moment</html>"]), ok = await node(t, good);
  const c = createPublicClient({ transport: rpc(`${bad.url}, ${ok.url}`) });
  assert.equal(await c.getBlockNumber(), 42n);
  assert.ok(bad.hits > 0);
});
test("a contract saying no is an answer, not a reason to ask another node", async (t) => {
  const no = await node(t, (r) => [200, JSON.stringify({ jsonrpc: "2.0", id: r.id, error: { code: 3, message: "execution reverted" } })]);
  const other = await node(t, good);
  const c = createPublicClient({ transport: rpc(`${no.url},${other.url}`) });
  await assert.rejects(c.call({ to: "0x0000000000000000000000000000000000000001" }));
  assert.equal(other.hits, 0);
});
test("no address is refused", () => { assert.throws(() => rpc(" , ")); });
