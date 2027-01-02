// Every launchpad that is switched on, as one. The launchpads can't see each other, so rules that span them live here.
import type { Coin, Fund, Pad } from "./chain.ts";
import { brief } from "./log.ts";
import type { PadId } from "./pads.ts";

type One = Pick<Pad, "id" | "coins" | "isLaunched" | "tokenOf" | "launchesInLastDay" | "today" | "planned"> & { fund?: Fund };

export class Launchpads<C extends One = Pad> {
  readonly all: C[];
  private last = new Map<PadId, Coin[]>();
  private aside: Set<string>;
  /** `aside`: "launchpad:repo id" of coins launched by mistake, so that repo may launch again somewhere else. */
  private extra: Set<string>;
  /** `extra`: "launchpad:repo id" of a repo that may launch there even though it has a coin elsewhere. */
  constructor(all: C[], aside = "", extra = "") {
    const list = (s: string) => new Set(s.split(/[\s,]+/).filter(Boolean));
    this.all = all; this.aside = list(aside); this.extra = list(extra);
  }

  isAside = (pad: PadId, repoId: string | number) => this.aside.has(`${pad}:${repoId}`);

  isExtra = (pad: PadId, repoId: string | number) => this.extra.has(`${pad}:${repoId}`);

  get = (id: unknown): C | undefined => this.all.find((c) => c.id === id);

  /**
   * Every coin, newest first, for pages. If one network can't be read, its last known coins are used, so the others
   * still show. Don't use this to decide anything. `all` includes the ones set aside.
   */
  async coins(all = false): Promise<Coin[]> {
    const got = await Promise.allSettled(this.all.map((c) => c.coins()));
    got.forEach((g, i) => {
      const { id } = this.all[i]!;
      if (g.status === "fulfilled") this.last.set(id, g.value);
      else console.error(`${id} coins:`, brief(g.reason));
    });
    const failed = got.find((g) => g.status === "rejected");
    if (failed && !this.last.size) throw failed.reason;
    return [...this.last.values()].flat().filter((c) => all || !this.isAside(c.pad, c.repoId)).sort((a, b) => b.launchedAt - a.launchedAt);
  }

  /** Where this repo's coin is. Fails if any network can't be read: a repo gets one coin in total,
   *  unless it was given an extra launch on `wanted`. */
  async find(repoId: number, wanted?: PadId): Promise<{ pad: PadId; token: string } | null> {
    const only = wanted && this.isExtra(wanted, repoId) ? wanted : null;
    const has = await Promise.all(this.all.map(async (c) => (!only || c.id === only) && !this.isAside(c.id, repoId) && c.isLaunched(repoId)));
    const at = this.all[has.indexOf(true)];
    return at ? { pad: at.id, token: await at.tokenOf(repoId) } : null;
  }

  /** Launchpads where fees can be shared, without coins that were set aside. */
  funds = (repoId?: number): { id: PadId; fund: Fund }[] =>
    this.all.flatMap((c) => (c.fund && (repoId === undefined || !this.isAside(c.id, repoId)) ? [{ id: c.id, fund: c.fund }] : []));

  /** Details of a coin whose launch has started, before any page lists it. */
  async planned(repoId: string, pad?: PadId) {
    for (const c of this.all) {
      if (pad && c.id !== pad) continue;
      const p = await c.planned?.(repoId);
      if (p) return p;
    }
    return null;
  }

  async launchesInLastDay(accountId: number): Promise<number> {
    return (await Promise.all(this.all.map((c) => c.launchesInLastDay(accountId)))).reduce((a, b) => a + b, 0);
  }

  /** The day's launches are shared: together the networks get no more than the highest single limit. */
  async roomToday(id: PadId): Promise<boolean> {
    const days = await Promise.all(this.all.map((c) => c.today()));
    const mine = days[this.all.findIndex((c) => c.id === id)]!;
    return mine.used < mine.limit && days.reduce((n, d) => n + d.used, 0) < Math.max(...days.map((d) => d.limit));
  }
}
