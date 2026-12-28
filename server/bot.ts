import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseCommand } from "./command.ts";
import { GitHubError, type Comment, type GitHub, type Mention } from "./github.ts";
import { brief } from "./log.ts";
import { judge, MAX_LAUNCHES_PER_ACCOUNT_PER_DAY } from "./rules.ts";

export type Launcher = {
  isLaunched(repoId: number): Promise<boolean>;
  tokenOf(repoId: number): Promise<string>;
  launchesInLastDay(accountId: number): Promise<number>;
  launch(i: { repoId: number; accountId: number; repo: string; name: string; symbol: string; contractURI: string }): Promise<string>;
};
type State = { threads: (Mention & { failingSince?: number })[]; done: number[]; tries: Record<string, number> };
const MAX_TRIES = 5;
const MAX_AGE = 7 * 86_400_000;
const GIVE_UP = 86_400_000;

export class Bot {
  private gh: GitHub;
  private chain: Launcher;
  private o: {
    handle: string; site: string; stateFile: string; log?: (s: string) => void;
    /** Test mode: act only in this repo ("owner/name"), and mark every reply as a test. */
    testRepo?: string;
  };
  private state: State;

  constructor(gh: GitHub, chain: Launcher, o: Bot["o"]) {
    this.gh = gh;
    this.chain = chain;
    this.o = o;
    try {
      this.state = JSON.parse(readFileSync(o.stateFile, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      this.state = { threads: [], done: [], tries: {} };
    }
  }

  private save() {
    this.state.done = this.state.done.slice(-5_000);
    mkdirSync(dirname(this.o.stateFile), { recursive: true });
    writeFileSync(this.o.stateFile + ".tmp", JSON.stringify(this.state));
    renameSync(this.o.stateFile + ".tmp", this.o.stateFile);
  }

  /**
   * One pass. Threads are saved, then marked read, and only then are their comments listed, so a comment that lands
   * in between makes the thread unread again instead of slipping through.
   */
  async tick() {
    for (const m of await this.gh.mentions()) {
      if (this.o.testRepo && m.repo.toLowerCase() !== this.o.testRepo.toLowerCase()) continue;
      if (!this.state.threads.some((t) => t.repo === m.repo && t.issue === m.issue)) this.state.threads.push(m);
      this.save();
      await this.gh.markRead(m.threadId);
    }
    for (const m of [...this.state.threads]) {
      try {
        if (await this.thread(m)) this.drop(m);
      } catch (e) {
        this.o.log?.(`${m.repo}#${m.issue}: ${brief(e)}`);
        // a deleted or blocked thread must not be retried forever
        const gone = e instanceof GitHubError && [404, 410, 451].includes(e.status);
        m.failingSince ??= Date.now();
        if (gone || Date.now() - m.failingSince > GIVE_UP) this.drop(m);
        this.save();
      }
    }
  }

  private drop(m: Mention) {
    this.state.threads = this.state.threads.filter((t) => t !== m);
    this.save();
  }

  private async thread(m: Mention): Promise<boolean> {
    let settled = true;
    // a little overlap; `done` keeps anything from being answered twice
    const since = m.since && new Date(Date.parse(m.since) - 600_000).toISOString();
    const said = [await this.gh.opening(m.repo, m.issue), ...(await this.gh.comments(m.repo, m.issue, since))];
    for (const c of said) {
      if (this.state.done.includes(c.id) || !parseCommand(c.body ?? "", this.o.handle)) continue;
      if (Date.now() - Date.parse(c.created_at) > MAX_AGE) continue;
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
      this.save();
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
    const name = cmd.name ?? repo.name.slice(0, 32);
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
        `Your share of trading fees builds up under your GitHub account. Collect it at ${this.o.site}/#claim`,
    );
  }

  private say(repo: string, issue: number, text: string) {
    const mark = "**Test only. No real coin exists, so please don't buy anything using this name.**\n\n";
    return this.gh.reply(repo, issue, this.o.testRepo ? mark + text : text);
  }

  private link = (token: string) => `https://www.clanker.world/clanker/${token}`;
}
