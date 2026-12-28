import { parseCommand } from "./command.ts";
import { GitHubError, type Comment, type GitHub, type Mention } from "./github.ts";
import { BadLogo, type Logos } from "./logo.ts";
import { brief } from "./log.ts";
import type { Store } from "./store.ts";
import { judge, MAX_LAUNCHES_PER_ACCOUNT_PER_DAY } from "./rules.ts";

export type Launcher = {
  isLaunched(repoId: number): Promise<boolean>;
  tokenOf(repoId: number): Promise<string>;
  launchesInLastDay(accountId: number): Promise<number>;
  roomToday(): Promise<boolean>;
  launch(i: { repoId: number; accountId: number; repo: string; name: string; symbol: string; contractURI: string }): Promise<string>;
};
type State = { threads: (Mention & { failingSince?: number })[]; done: number[]; tries: Record<string, number>;
  /** The bot's own repos: ignore anything said before `from`, and look for news since `seen`. */
  own?: { from: number; seen: number };
};
const MAX_TRIES = 5;
const MAX_AGE = 7 * 86_400_000;
const GIVE_UP = 86_400_000;
const LOCK_MS = 6 * 60_000; // longer than one run can last

export class Bot {
  private gh: GitHub;
  private chain: Launcher;
  private o: {
    handle: string; site: string; log?: (s: string) => void;
    /** Test mode: act only in this repo ("owner/name"), and mark every reply as a test. */
    testRepo?: string;
  };
  private store: Store;
  private logos: Logos;
  private state: State = { threads: [], done: [], tries: {} };
  private deadline = Infinity;

  constructor(gh: GitHub, chain: Launcher, store: Store, logos: Logos, o: Bot["o"]) {
    this.gh = gh;
    this.chain = chain;
    this.store = store;
    this.logos = logos;
    this.o = o;
  }

  /** Adds threads from the bot's own repos, so its account can launch coins like any other. */
  private async ownRepos() {
    const now = Date.now();
    if (!this.state.own) {
      this.state.own = { from: now, seen: now };
      return this.save();
    }
    // looks back a little further than the last mark; `done` keeps anything from being answered twice
    const since = new Date(Math.max(this.state.own.from, this.state.own.seen - 120_000)).toISOString().replace(/\.\d+Z/, "Z");
    for (const m of await this.gh.own(this.o.handle, since)) {
      if (this.o.testRepo && m.repo.toLowerCase() !== this.o.testRepo.toLowerCase()) continue;
      if (!this.state.threads.some((t) => t.repo === m.repo && t.issue === m.issue)) this.state.threads.push(m);
    }
    if (this.state.threads.length || now - this.state.own.seen > 300_000) {
      this.state.own.seen = now;
      await this.save();
    }
  }

  private save() {
    this.state.done = this.state.done.slice(-5_000);
    return this.store.write("bot", JSON.stringify(this.state));
  }

  /** Returns false if another run is still busy. No new work starts after `deadline`. */
  async tick(deadline = Infinity): Promise<boolean> {
    const release = await this.store.lock("bot", LOCK_MS, 0);
    if (!release) return false;
    try {
      this.deadline = deadline;
      const saved = await this.store.read("bot");
      this.state = saved ? JSON.parse(saved) : { threads: [], done: [], tries: {} };
      await this.pass();
    } finally {
      await release();
    }
    return true;
  }

  /**
   * One pass. Threads are saved, then marked read, and only then are their comments listed, so a comment that lands
   * in between makes the thread unread again instead of slipping through.
   */
  private async pass() {
    for (const m of await this.gh.mentions()) {
      if (this.o.testRepo && m.repo.toLowerCase() !== this.o.testRepo.toLowerCase()) continue;
      if (!this.state.threads.some((t) => t.repo === m.repo && t.issue === m.issue)) this.state.threads.push(m);
      await this.save();
      await this.gh.markRead(m.threadId);
    }
    // a problem here must not stop launches for everyone else
    await this.ownRepos().catch((e) => this.o.log?.(`own repos: ${brief(e)}`));
    for (const m of [...this.state.threads]) {
      if (Date.now() > this.deadline) return;
      try {
        if (await this.thread(m)) await this.drop(m);
      } catch (e) {
        this.o.log?.(`${m.repo}#${m.issue}: ${brief(e)}`);
        // a deleted or blocked thread must not be retried forever
        const gone = e instanceof GitHubError && [404, 410, 451].includes(e.status);
        m.failingSince ??= Date.now();
        if (gone || Date.now() - m.failingSince > GIVE_UP) await this.drop(m);
        else await this.save();
      }
    }
  }

  private drop(m: Mention) {
    this.state.threads = this.state.threads.filter((t) => t !== m);
    return this.save();
  }

  private async thread(m: Mention): Promise<boolean> {
    let settled = true;
    // a little overlap; `done` keeps anything from being answered twice
    const since = m.since && new Date(Date.parse(m.since) - 600_000).toISOString();
    const said = [await this.gh.opening(m.repo, m.issue), ...(await this.gh.comments(m.repo, m.issue, since))];
    for (const c of said) {
      if (this.state.done.includes(c.id) || !parseCommand(c.body ?? "", this.o.handle)) continue;
      if (Date.now() - Date.parse(c.created_at) > MAX_AGE) continue;
      if (m.repo.split("/")[0]!.toLowerCase() === this.o.handle.toLowerCase() && Date.parse(c.created_at) < (this.state.own?.from ?? 0)) continue;
      if (Date.now() > this.deadline) return false;
      try {
        await this.handle(m, c);
        this.state.done.push(c.id);
        delete this.state.tries[c.id];
      } catch (e) {
        this.o.log?.(`comment ${c.id}: ${brief(e)}`);
        const tries = (this.state.tries[c.id] = (this.state.tries[c.id] ?? 0) + 1);
        if (tries < MAX_TRIES) settled = false;
        else {
          this.state.done.push(c.id);
          delete this.state.tries[c.id];
          await this.say(m.repo, m.issue, "I couldn't launch this coin right now. Please try again later.").catch(() => {});
        }
      }
      await this.save();
    }
    return settled;
  }

  private async handle(m: Mention, listed: Comment) {
    // Read both again: the decision must rest on what GitHub says now, not on a list from a moment ago.
    const [repo, comment] = await Promise.all([
      this.gh.repo(m.repo),
      listed.id < 0 ? this.gh.opening(m.repo, m.issue) : this.gh.comment(m.repo, listed.id),
    ]);
    const cmd = parseCommand(comment.body ?? "", this.o.handle);
    const verdict = judge(repo, comment);
    const say = (text: string) => this.say(repo.full_name, m.issue, text);
    if (!verdict.ok) {
      if (verdict.reply) await say(verdict.reply);
      return;
    }
    if (!cmd) return;
    if (await this.chain.isLaunched(repo.id)) {
      const token = await this.chain.tokenOf(repo.id);
      await say(`This repo already has its coin${this.o.testRepo ? "." : `: ${this.link(token)}`}`);
      return;
    }
    if (cmd.kind === "invalid") {
      await say(`${cmd.reason}\n\nTry: \`@${this.o.handle} launch FASTDB\``);
      return;
    }
    if ((await this.chain.launchesInLastDay(repo.owner.id)) >= MAX_LAUNCHES_PER_ACCOUNT_PER_DAY) {
      await say(`Each account can launch ${MAX_LAUNCHES_PER_ACCOUNT_PER_DAY} coins a day. Please try again tomorrow.`);
      return;
    }
    if (!(await this.chain.roomToday())) {
      await say(`All of today's launches are taken. Post the command again after 00:00 UTC and I'll try then.`);
      return;
    }
    const name = cmd.name ?? repo.name.slice(0, 32);
    // before the launch, so the logo is there when wallets and explorers first look the coin up
    try {
      await this.logos.set(repo.id, cmd.image);
    } catch (e) {
      if (!(e instanceof BadLogo)) throw e;
      await say(e.message);
      return;
    }
    const token = await this.chain.launch({
      repoId: repo.id, accountId: repo.owner.id, repo: repo.full_name, name, symbol: cmd.symbol,
      contractURI: `${this.o.site}/meta/${repo.id}`,
    });
    this.o.log?.(`launched ${cmd.symbol} for ${repo.full_name}: ${token}`);
    if (this.o.testRepo) {
      await say(`$${cmd.symbol} launched on a private test copy of Base.`);
      return;
    }
    await say(
      `**$${cmd.symbol} is live on Base.** ${this.link(token)}\n\nToken: \`${token}\`\n\n` +
        `Your share of trading fees builds up under your GitHub account. Collect it at ${this.o.site}/#/collect\n\n` +
        `See it in the feed: ${this.o.site}/#/coin/${repo.id}`,
    );
  }

  private say(repo: string, issue: number, text: string) {
    const mark = "**Test only. No real coin exists, so please don't buy anything using this name.**\n\n";
    return this.gh.reply(repo, issue, this.o.testRepo ? mark + text : text);
  }

  private link = (token: string) => `https://www.clanker.world/clanker/${token}`;
}
