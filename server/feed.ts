// What the home page shows: every coin with its repo's activity (from GitHub) and its market (from DexScreener, or
// straight from the pool). GitHub is only asked by `refresh`, on the bot's schedule, so visitors can't use up its limit.
import { aboutOf, savedAbout, type About } from "./about.ts";
import type { Coin } from "./chain.ts";
import { GitHubError, type GitHub, type News } from "./github.ts";
import type { Logos } from "./logo.ts";
import { PADS, type PadId } from "./pads.ts";
import { brief } from "./log.ts";
import type { Store } from "./store.ts";

export type RepoFacts = {
  at: number;
  /** The repo was deleted or made private. */
  gone?: boolean;
  fullName?: string; description?: string; language?: string; stars?: number; pushedAt?: string;
  /** Commits a week, oldest first. */
  weeks?: number[];
} & Partial<News>;
export type Market = { price?: number | null; /** For price history. */ pool?: string; usd: number | null; change24h: number | null; volume24h: number | null };
export type FeedItem = Coin & { facts: RepoFacts | null; market: Market | null; logo: boolean;
  /** Left out of the home page. Its own page still works. */
  hidden?: boolean;
  /** What the owner added when launching. */
  own?: About };

const STALE = 30 * 60_000;
const PER_RUN = 25; // three GitHub calls each
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** What each coin has earned so far, as far as we've seen: the most it had to collect, added up between collections. */
type Earned = Record<string, { last: string; total: string }>;
/** What owners had collected before this was counted (2026-12-31), read from the chains. */
const BEFORE: Record<string, bigint> = {
  "pons:1515626639": 123294256062308291n, "bankr:1515626639": 1728896400000000n, "stonkfun:1515626639": 446358713n, "pumpfun:1515626639": 31680193n, "clanker:384599242": 11857655066052937n,
};
const nameOf = (c: Pick<Coin, "pad" | "repoId">) => `${c.pad}:${c.repoId}`;

export class Feed {
  private chain: { coins(): Promise<Coin[]> };
  private gh: GitHub;
  private store: Store;
  private logos: Logos;
  private dex: string;
  private hidden: Set<string>;
  private cache: { at: number; items: Promise<FeedItem[]> } | null = null;

  constructor(chain: Feed["chain"], gh: GitHub, store: Store, logos: Logos, dex = "https://api.dexscreener.com", hidden = "") {
    this.hidden = new Set(hidden.split(",").map((x) => x.trim()).filter(Boolean));
    this.chain = chain; this.gh = gh; this.store = store; this.logos = logos; this.dex = dex;
  }

  private async saved(): Promise<Record<string, RepoFacts>> {
    return JSON.parse((await this.store.read("repos")) ?? "{}");
  }

  /** What the repo says about itself, once it has been looked at. */
  about = async (repoId: string) => { const f = (await this.saved())[repoId]; return f && !f.gone ? f.description ?? "" : null; };

  private earnings = async (): Promise<Earned> => JSON.parse((await this.store.read("earned")) ?? "{}");
  async earned(c: Coin): Promise<string> {
    const e = (await this.earnings())[nameOf(c)], now = BigInt(c.uncollected ?? c.fees), last = BigInt(e?.last ?? 0);
    return String(BigInt(e?.total ?? BEFORE[nameOf(c)] ?? 0) + (now > last ? now - last : 0n));
  }
  private async countEarnings(coins: Coin[]) {
    const all = await this.earnings();
    let changed = false;
    for (const c of coins) {
      const last = c.uncollected ?? c.fees, e = all[nameOf(c)];
      if (e ? e.last === last : last === "0") continue;
      const more = BigInt(last) - BigInt(e?.last ?? 0);
      all[nameOf(c)] = { last, total: String(BigInt(e?.total ?? BEFORE[nameOf(c)] ?? 0) + (more > 0n ? more : 0n)) };
      changed = true;
    }
    if (changed) await this.store.write("earned", JSON.stringify(all));
  }

  /** Updates the repos looked at longest ago. */
  async refresh(deadline = Infinity, now = Date.now()) {
    const coins = await this.chain.coins();
    if (!coins.length) return;
    await this.countEarnings(coins);
    const facts = await this.saved();
    const due = coins
      .filter((c) => now - (facts[c.repoId]?.at ?? 0) > STALE)
      .sort((a, b) => (facts[a.repoId]?.at ?? 0) - (facts[b.repoId]?.at ?? 0))
      .slice(0, PER_RUN);
    if (!due.length) return;
    for (const c of due) {
      if (Date.now() > deadline) break;
      try {
        const r = await this.gh.repoById(Number(c.repoId));
        const weeks = await this.gh.weeklyCommits(r.full_name);
        const news = r.private ? null : await this.gh.news(r.full_name).catch(() => null);
        facts[c.repoId] = r.private ? { at: now, gone: true } : {
          at: now, fullName: r.full_name, description: (r.description ?? "").slice(0, 200), language: r.language ?? undefined,
          stars: r.stargazers_count, pushedAt: r.pushed_at,
          // GitHub answers "still counting" the first time: keep the old numbers, and try again next run
          weeks: weeks ?? facts[c.repoId]?.weeks,
          commits: (news ?? facts[c.repoId])?.commits, releases: (news ?? facts[c.repoId])?.releases,
        };
        if (!weeks && !r.private) facts[c.repoId]!.at = now - STALE + 60_000;
      } catch (e) {
        if (e instanceof GitHubError && [404, 410, 451].includes(e.status)) facts[c.repoId] = { at: now, gone: true };
        else { console.error("feed:", brief(e)); break; }
      }
    }
    await this.store.write("repos", JSON.stringify(facts));
    this.cache = null;
  }

  /** Commits and releases for one coin's page. */
  async news(repoId: string): Promise<News> {
    const f = (await this.saved())[repoId];
    return { commits: f?.commits ?? [], releases: f?.releases ?? [] };
  }

  /** Kept for 15 seconds. */
  list(): Promise<FeedItem[]> {
    if (!this.cache || Date.now() - this.cache.at > 15_000) {
      const entry = { at: Date.now(), items: this.build() };
      this.cache = entry;
      entry.items.catch(() => { if (this.cache === entry) this.cache = null; });
    }
    return this.cache.items;
  }

  private async build(): Promise<FeedItem[]> {
    const [coins, facts, logos, about] = await Promise.all([this.chain.coins(), this.saved(), this.logos.ids(), savedAbout(this.store)]);
    const markets = await this.markets(coins.slice(0, 300));
    const brief = (id: string) => { if (!facts[id]) return null; const { commits: _, releases: _r, ...f } = facts[id]; return f; };
    return coins.map(({ due: _, ...c }) => ({ ...c, facts: brief(c.repoId), market: markets.get(c.token.toLowerCase()) ?? null, logo: logos.has(c.repoId), ...(this.hidden.has(c.repoId) || this.hidden.has(`${c.pad}:${c.repoId}`) ? { hidden: true } : {}), ...(aboutOf(about, c.pad, c.repoId) ? { own: aboutOf(about, c.pad, c.repoId) } : {}) }));
  }

  /** The feed still works without prices, so a DexScreener problem is never an error for visitors. */
  private async markets(coins: Coin[]): Promise<Map<string, Market>> {
    const out = new Map<string, Market & { depth: number }>();
    const groups = (Object.keys(PADS) as PadId[]).flatMap((pad) => {
      const tokens = coins.filter((c) => c.pad === pad).map((c) => c.token);
      return Array.from({ length: Math.ceil(tokens.length / 30) }, (_, i) => ({ dex: PADS[pad].dex, tokens: tokens.slice(i * 30, i * 30 + 30) }));
    });
    await Promise.all(groups.map(async (g) => {
      try {
        const r = await fetch(`${this.dex}/tokens/v1/${g.dex}/${g.tokens.join(",")}`, { signal: AbortSignal.timeout(5_000) });
        const pairs = (await r.json()) as any[];
        if (!r.ok || !Array.isArray(pairs)) return;
        for (const p of pairs) {
          const k = String(p?.baseToken?.address).toLowerCase();
          const depth = num(p?.liquidity?.usd) ?? 0;
          if ((out.get(k)?.depth ?? -1) >= depth) continue;
          out.set(k, { price: num(Number(p.priceUsd ?? NaN)), pool: typeof p.pairAddress === "string" ? p.pairAddress : undefined, usd: num(p.marketCap) ?? num(p.fdv), change24h: num(p.priceChange?.h24), volume24h: num(p.volume?.h24), depth });
        }
      } catch {}
    }));
    return new Map([...out].map(([k, { depth: _, ...m }]) => [k, m]));
  }
}
