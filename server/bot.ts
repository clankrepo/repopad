import { saveAbout } from "./about.ts";
import { parseCommand, type Command } from "./command.ts";
import { GitHubError, type Comment, type GitHub, type Mention } from "./github.ts";
import { BadLogo, type Logos } from "./logo.ts";
import { brief } from "./log.ts";
import type { Fund, LaunchOrder } from "./chain.ts";
import type { FeedItem } from "./feed.ts";
import { badge, describe, PADS, type PadId } from "./pads.ts";
import type { Store } from "./store.ts";
import { judge, MAX_LAUNCHES_PER_ACCOUNT_PER_DAY } from "./rules.ts";

export type Launcher = {
  find(repoId: number, wanted?: PadId): Promise<{ pad: PadId; token: string } | null>;
  launchesInLastDay(accountId: number): Promise<number>;
  roomToday(pad: PadId): Promise<boolean>;
  /** We gave this repo an extra launch there, so its owner's own daily limit doesn't apply. */
  isExtra(pad: PadId, repoId: number): boolean;
  /** Launchpads where fees can be shared. */
  funds(repoId?: number): { id: PadId; fund: Fund }[];
  /** undefined if this launchpad isn't switched on. */
  get(pad: PadId): { launch(i: LaunchOrder): Promise<string> } | undefined;
};
type State = { threads: (Mention & { failingSince?: number })[]; done: number[]; tries: Record<string, number>;
  /** The bot's own repos: ignore anything said before `from`, and look for news since `seen`. */
  own?: { from: number; seen: number };
};
/** SOL, from lamports. */
const sol = (n: string | bigint) => `${(Number(n) / 1e9).toLocaleString("en", { maximumFractionDigits: 4 })} SOL`;
const usd = (n: number) => `$${n.toLocaleString("en", n < 1 ? { maximumSignificantDigits: 3 } : n < 1_000 ? { maximumFractionDigits: 2 } : { notation: "compact", maximumFractionDigits: 1 })}`;
const person = (login: string) => `[${login}](https://github.com/${login})`; // a link, so nobody is notified twice
const MAX_CHECKS = 30;
const MAX_TRIES = 5;
const MAX_AGE = 7 * 86_400_000;
const GIVE_UP = 86_400_000;
const LOCK_MS = 6 * 60_000; // longer than one run can last

export class Bot {
  private gh: GitHub;
  private chain: Launcher;
  private o: {
    handle: string; site: string; avatars: string; log?: (s: string) => void;
    /** Test mode: act only in this repo ("owner/name"), and mark every reply as a test. */
    testRepo?: string;
    /** The feed's coins, for `stats`. */
    coins?: () => Promise<FeedItem[]>;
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
    if (await this.store.once("bounties", 110_000)) await this.bounties().catch((e) => this.o.log?.(`bounties: ${brief(e)}`));
  }

  /** Gives each bounty to whoever wrote the merged pull request that closed its issue. */
  private async bounties() {
    const all = (await Promise.all(this.chain.funds().map(async ({ fund }) => (await fund.bounties()).map((b) => ({ ...b, fund }))))).flat()
      .filter((b) => !this.o.testRepo || b.repo.toLowerCase() === this.o.testRepo.toLowerCase());
    // everyone gets a turn when there are many
    const from = all.length > MAX_CHECKS ? (Math.floor(Date.now() / 120_000) * MAX_CHECKS) % all.length : 0;
    for (const b of [...all.slice(from), ...all.slice(0, from)].slice(0, MAX_CHECKS)) {
      if (Date.now() > this.deadline) return;
      try {
        if (!b.to) {
          const now = await this.gh.closed(b.node);
          const gone = !now || now.repoId !== b.repoId;
          if (gone || b.lostSince) await b.fund.lost(b.repoId, b.issue, gone);
          if (gone || !now.by) continue;
          const a = now.by.author, to = a && a.id !== b.owner ? { ...a, pr: now.by.number } : null;
          await b.fund.award(b.repoId, b.issue, to);
          b.to = to ?? "owner";
        }
        const { full_name } = await this.gh.repoById(b.repoId), what = sol(b.amount);
        await this.say(full_name, b.issue, b.to === "owner"
          ? `This is fixed, so the ${what} bounty went back to the repo's owner. It can only be paid to another person's GitHub account.`
          : `**The ${what} bounty goes to @${b.to.login}** for #${b.to.pr}.\n\nCollect it by signing in with GitHub at ${this.o.site}/#/collect`);
        await b.fund.announced(b.repoId, b.issue);
      } catch (e) { this.o.log?.(`bounty ${b.repo}#${b.issue}: ${brief(e)}`); }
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
          await this.say(m.repo, m.issue, /\blaunch\b/i.test(c.body) ? "I couldn't launch this coin right now. Please try again later." : "I couldn't do that right now. Please try again later.").catch(() => {});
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
    // anyone may ask how a coin is doing, so the answers are rationed
    if (cmd?.kind === "stats") {
      if (!repo.private && (await this.store.once(`stats:${repo.id}`, 600_000))) await this.stats(repo.id, cmd.pad, say);
      return;
    }
    if (!verdict.ok) {
      if (verdict.reply) await say(verdict.reply);
      return;
    }
    if (!cmd) return;
    if (cmd.kind === "split" || cmd.kind === "bounty") return this.share(cmd, repo.id, m.issue, comment, repo.full_name, say);
    if (cmd.kind === "invalid" && cmd.example) return void (await say(`${cmd.reason}\n\nTry: \`@${this.o.handle} ${cmd.example}\``));
    const coin = await this.chain.find(repo.id, cmd.kind === "launch" ? cmd.pad : undefined);
    if (coin) {
      await say(`This repo already has its coin${this.o.testRepo ? "." : `: ${PADS[coin.pad].trade}${coin.token}`}`);
      return;
    }
    if (cmd.kind === "invalid") {
      await say(`${cmd.reason}\n\nTry: \`@${this.o.handle} launch FASTDB\``);
      return;
    }
    if (await this.gh.isEmpty(repo.full_name)) {
      await say("This repo is empty. Push some code first, then post the command again.");
      return;
    }
    const at = this.chain.get(cmd.pad);
    const { name: padName, network, trade } = PADS[cmd.pad];
    if (!at) {
      await say(`Launching on ${padName} isn't open yet.`);
      return;
    }
    if (!this.chain.isExtra(cmd.pad, repo.id) && (await this.chain.launchesInLastDay(repo.owner.id)) >= MAX_LAUNCHES_PER_ACCOUNT_PER_DAY) {
      await say(`Each account can launch ${MAX_LAUNCHES_PER_ACCOUNT_PER_DAY} coins a day. Please try again tomorrow.`);
      return;
    }
    if (!(await this.chain.roomToday(cmd.pad))) {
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
    const about = cmd.about ?? {};
    await saveAbout(this.store, cmd.pad, repo.id, about);
    let description = describe(repo.full_name, about.description ?? repo.description);
    // Pons has no place for links of the owner's own, so they go in the text
    if (cmd.pad === "pons") description = [description, about.website, about.x, about.telegram].filter(Boolean).join(" ");
    const token = await at.launch({
      repoId: repo.id, accountId: repo.owner.id, repo: repo.full_name, name, symbol: cmd.symbol,
      contractURI: `${this.o.site}/meta/${repo.id}/${cmd.pad}`, description,
      logo: cmd.image ? `${this.o.site}/logo/${repo.id}` : `${this.o.avatars}/u/${repo.owner.id}`,
    });
    this.o.log?.(`launched ${cmd.symbol} for ${repo.full_name}: ${token}`);
    if (this.o.testRepo) {
      await say(`$${cmd.symbol} launched on a private test copy of ${network}.`);
      return;
    }
    await say(
      `**$${cmd.symbol} is live on ${cmd.pad === "clanker" ? network : `${padName}, on ${network}`}.** ${trade}${token}\n\nToken: \`${token}\`\n\n` +
        (cmd.pad === "bankr" ? "For the first 24 hours, no wallet can hold more than 2% of the supply.\n\n" : "") +
        (cmd.pad === "stonkfun" ? "Its StonkFun page can take a few minutes to appear.\n\n" : "") +
        `Your share of trading fees builds up under your GitHub account. Collect it at ${this.o.site}/#/collect\n\n` +
        `See it in the feed: ${this.o.site}/#/coin/${repo.id}/${cmd.pad}\n\n` +
        `Show it in your README:\n\n\`\`\`md\n${badge(this.o.site, repo.id, cmd.pad, cmd.symbol)}\n\`\`\`` +
        (this.chain.funds(repo.id).some((x) => x.id === cmd.pad) ? `\n\nShare your fees with \`@${this.o.handle} split @name 20%\`, or comment \`@${this.o.handle} bounty 0.5 SOL\` on an issue to reward whoever fixes it.` : ""),
    );
  }

  private async stats(repoId: number, pad: PadId | undefined, say: (text: string) => Promise<unknown>) {
    const all = ((await this.o.coins?.()) ?? []).filter((c) => c.repoId === String(repoId) && (!pad || c.pad === pad));
    const shown = all.some((c) => !c.hidden) ? all.filter((c) => !c.hidden) : all;
    if (!shown.length) return void (await say(`I can't find a coin for this repo${pad ? ` on ${PADS[pad].name}` : ""}.`));
    const rows = shown.map((c) => {
      const { name, coin, decimals } = PADS[c.pad], m = c.market, left = Number(c.uncollected ?? c.fees) / 10 ** decimals;
      const day = m?.change24h == null ? "–" : `${m.change24h > 0 ? "+" : ""}${m.change24h.toFixed(1)}%`;
      return `| [$${c.symbol} on ${name}](${this.o.site}/#/coin/${repoId}/${c.pad}) | ${m?.price != null ? usd(m.price) : "–"} | ${m?.usd != null ? usd(m.usd) : c.cap ? `${c.cap.toLocaleString("en", { maximumFractionDigits: 2 })} ${coin}` : "–"} | ${day} | ${m?.volume24h != null ? usd(m.volume24h) : "–"} | ${left.toLocaleString("en", { maximumFractionDigits: 4 })} ${coin} |`;
    });
    await say(`| Coin | Price | Market cap | 24 hours | Traded in 24 hours | Fees to collect |\n|---|---|---|---|---|---|\n${rows.join("\n")}`);
  }

  /** Splits and bounties. The comment is already known to be the repo owner's own, unedited words. */
  private async share(cmd: Extract<Command, { kind: "split" | "bounty" }>, repoId: number, issue: number, comment: Comment, repo: string, say: (text: string) => Promise<unknown>) {
    const can = this.chain.funds(repoId), names = can.map((x) => PADS[x.id].name).join(" and ");
    const here = (await Promise.all(can.filter((x) => !cmd.pad || x.id === cmd.pad).map(async (x) => ({ ...x, owner: await x.fund.ownerOf(repoId) })))).filter((x) => x.owner !== null);
    if (!here.length) {
      const other = await this.chain.find(repoId, cmd.pad);
      return void (await say(!other ? "This repo doesn't have a coin yet." : names ? `This only works for coins on ${names}. This repo's coin is on ${PADS[other.pad].name}.` : "This isn't open yet."));
    }
    const mine = here.filter((x) => x.owner === comment.user!.id);
    if (!mine.length) return void (await say("Only the GitHub account that launched this coin can share its fees."));

    if (cmd.kind === "split") {
      const people = [];
      for (const { login, percent } of cmd.people) {
        const p = await this.gh.person(login);
        if (!p) return void (await say(`I can't find a person called ${login} on GitHub.`));
        if (p.id === comment.user!.id) return void (await say("You keep whatever you don't share, so leave yourself out."));
        people.push({ ...p, percent });
      }
      for (const x of mine) await x.fund.split(repoId, people);
      const where = mine.map((x) => PADS[x.id].name).join(" and "), left = 100 - people.reduce((n, p) => n + p.percent, 0);
      return void (await say(people.length
        ? `From now on, your fees on ${where} are shared like this:\n\n${people.map((p) => `- ${person(p.login)}: ${p.percent}%`).join("\n")}\n- You: ${left}%\n\n` +
          `Fees earned before this stay with whoever they already belonged to. Everyone collects their own part by signing in with GitHub at ${this.o.site}/#/collect`
        : `Fees on ${where} aren't shared any more. What people have already earned is still theirs to collect.`));
    }

    if (cmd.amount === null) {
      let back = 0n;
      for (const x of mine) back += BigInt((await x.fund.cancel(repoId, issue)) ?? 0);
      return void (await say(back ? `The bounty is cancelled. ${sol(back)} is back in your fees.` : "There's no bounty on this issue."));
    }
    if (mine.length > 1) return void (await say(`This repo has coins on ${mine.map((x) => PADS[x.id].name).join(" and ")}. Say which one pays: \`@${this.o.handle} bounty ${Number(cmd.amount) / 1e9} SOL on ${mine[0]!.id === "pumpfun" ? "pump" : mine[0]!.id}\``));
    const [{ id, fund }] = mine as [(typeof mine)[0]], min = BigInt(PADS[id].min!);
    if (cmd.amount < min) return void (await say(`A bounty needs to be at least ${sol(min)}.`));
    const at = await this.gh.issue(repo, issue);
    if (at.pull_request) return void (await say("Put the bounty on an issue. It goes to whoever writes the pull request that fixes it."));
    if (at.state !== "open") return void (await say("This issue is closed. Reopen it first."));
    const got = await fund.reserve(repoId, issue, cmd.amount, { node: at.node_id, comment: comment.id });
    if (!got.ok) {
      return void (await say(got.has ? `This issue already has a bounty of ${sol(got.has)}. To change it, first post \`@${this.o.handle} bounty cancel\`.`
        : `Your coin has ${sol(got.short ?? "0")} of your own fees to offer right now, which is less than ${sol(cmd.amount)}.`));
    }
    await say(`**${sol(cmd.amount)} bounty.** It goes to whoever writes the pull request that closes this issue, once it's merged. The money is set aside from the repo's coin fees.\n\n` +
      `The repo's owner can cancel it until then with \`@${this.o.handle} bounty cancel\`. Owner: the author of any merged pull request that says it fixes #${issue} gets paid, so check for that before you merge.`);
  }

  private say(repo: string, issue: number, text: string) {
    const mark = "**Test only. No real coin exists, so please don't buy anything using this name.**\n\n";
    return this.gh.reply(repo, issue, this.o.testRepo ? mark + text : text);
  }
}
