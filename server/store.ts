// What must survive between runs, and locks that hold across machines. FileStore is for one long-running server,
// RedisStore (Upstash REST) for serverless, where every request may be a different machine.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Store {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  /** True for the first caller in each `ttlMs`. */
  once(key: string, ttlMs: number): Promise<boolean>;
  /** Waits up to `waitMs` for the lock. Returns its release function, or null. The lock frees itself after `ttlMs`. */
  lock(key: string, ttlMs: number, waitMs: number): Promise<(() => Promise<void>) | null>;
}

async function keepTrying(waitMs: number, take: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + waitMs;
  while (!(await take())) {
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 250 + Math.random() * 250));
  }
  return true;
}

export class FileStore implements Store {
  private file: string;
  private expiry = new Map<string, number>();
  private holder = new Map<string, string>();
  constructor(file: string) { this.file = file; }

  private all(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw e;
    }
  }
  async read(key: string) { return this.all()[key] ?? null; }
  async write(key: string, value: string) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify({ ...this.all(), [key]: value }));
    renameSync(this.file + ".tmp", this.file);
  }
  async once(key: string, ttlMs: number) {
    const now = Date.now();
    for (const [k, t] of this.expiry) if (t <= now) this.expiry.delete(k);
    if (this.expiry.has(key)) return false;
    this.expiry.set(key, now + ttlMs);
    return true;
  }
  async lock(key: string, ttlMs: number, waitMs: number) {
    const k = `lock:${key}`;
    if (!(await keepTrying(waitMs, () => this.once(k, ttlMs)))) return null;
    const me = randomUUID();
    this.holder.set(k, me);
    return async () => { if (this.holder.get(k) === me) this.expiry.delete(k); };
  }
}

const RELEASE = `if redis.call("get",KEYS[1])==ARGV[1] then return redis.call("del",KEYS[1]) else return 0 end`;

export class RedisStore implements Store {
  private url: string;
  private token: string;
  constructor(url: string, token: string) { this.url = url; this.token = token; }

  private async run<T>(...command: (string | number)[]): Promise<T> {
    const r = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(10_000),
    });
    const v = (await r.json().catch(() => ({}))) as { result?: T; error?: string };
    if (!r.ok || v.error) throw new Error(`Redis ${command[0]} failed: ${v.error ?? r.status}`);
    return v.result as T;
  }
  // the project's first name. Changing it would lose sight of everything stored
  read = (key: string) => this.run<string | null>("GET", `clankrepo:${key}`);
  async write(key: string, value: string) { await this.run("SET", `clankrepo:${key}`, value); }
  private take = async (key: string, value: string, ttlMs: number) =>
    (await this.run<string | null>("SET", `clankrepo:${key}`, value, "NX", "PX", ttlMs)) === "OK";
  once = (key: string, ttlMs: number) => this.take(key, "1", ttlMs);
  async lock(key: string, ttlMs: number, waitMs: number) {
    const me = randomUUID();
    if (!(await keepTrying(waitMs, () => this.take(`lock:${key}`, me, ttlMs)))) return null;
    // only release our own lock: ours may have expired and been taken by someone else
    return async () => { await this.run("EVAL", RELEASE, 1, `clankrepo:lock:${key}`, me).catch(() => {}); };
  }
}
