// The four Upstash REST commands the store uses, in memory.
import { createServer } from "node:http";

export async function fakeRedis(token: string) {
  const data = new Map<string, { v: string; until: number }>();
  const get = (k: string) => {
    const e = data.get(k);
    if (e && e.until <= Date.now()) data.delete(k);
    return data.get(k)?.v ?? null;
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const reply = (status: number, v: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: "WRONGPASS" });
    const [cmd, a, b, ...rest] = JSON.parse(raw).map(String) as string[];
    if (cmd === "GET") return reply(200, { result: get(a!) });
    if (cmd === "SET") {
      if (rest[0] === "NX" && get(a!) !== null) return reply(200, { result: null });
      data.set(a!, { v: b!, until: rest[1] === "PX" ? Date.now() + Number(rest[2]) : Infinity });
      return reply(200, { result: "OK" });
    }
    if (cmd === "EVAL") { // the release script: EVAL script 1 key value
      const same = get(rest[0]!) === rest[1];
      if (same) data.delete(rest[0]!);
      return reply(200, { result: same ? 1 : 0 });
    }
    reply(400, { error: "ERR unknown command" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, data,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
