// A coin's price history, from GeckoTerminal. It allows about 30 questions a minute, so answers are kept and shared.
import type { PadId } from "./pads.ts";
import { PADS } from "./pads.ts";
import type { Store } from "./store.ts";

/** Seconds since 1970, and the price in dollars. */
export type Point = [number, number];
const KEEP = 5 * 60_000;
const DAY = 86_400;

export class Prices {
  private store: Store;
  private api: string;
  constructor(store: Store, api = "https://api.geckoterminal.com/api/v2") { this.store = store; this.api = api; }

  /** The last known history, looked up again at most every 5 minutes. Never fails: a page works without it. */
  async history(pad: PadId, repoId: string, pool: string | undefined, launchedAt: number): Promise<Point[]> {
    const name = `prices:${pad}:${repoId}`;
    const saved = JSON.parse((await this.store.read(name)) ?? "[]") as Point[];
    // all visitors together ask at most every 3 seconds
    if (!pool || !(await this.store.once(`${name}:asked`, KEEP)) || !(await this.store.once(`gecko:${Math.floor(Date.now() / 3_000)}`, 6_000))) return saved;
    const age = (Date.now() / 1000 - launchedAt) / DAY;
    const step = age < 2 ? "minute?aggregate=15" : age < 14 ? "hour?aggregate=1" : age < 90 ? "hour?aggregate=4" : "day?aggregate=1";
    try {
      const r = await fetch(`${this.api}/networks/${PADS[pad].dex}/pools/${encodeURIComponent(pool)}/ohlcv/${step}&limit=400&currency=usd`, { signal: AbortSignal.timeout(6_000) });
      const list = ((await r.json()) as any)?.data?.attributes?.ohlcv_list;
      if (!r.ok || !Array.isArray(list)) return saved;
      const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
      const rows = list.filter((x) => Array.isArray(x) && ok(x[0]) && ok(x[1]) && ok(x[4])).sort((a, b) => a[0] - b[0]);
      if (!rows.length) return saved;
      const points: Point[] = [[rows[0][0], rows[0][1]], ...rows.map((x): Point => [x[0], x[4]])];
      await this.store.write(name, JSON.stringify(points));
      return points;
    } catch { return saved; }
  }
}
