// Real GitHub comments, pretend money: coins launch on a local Base fork only.
import { GitHub, type Mention } from "../server/github.ts";
import { startStack } from "./stack.ts";

const token = process.env.GITHUB_BOT_TOKEN?.trim();
const repo = process.env.TEST_REPO;
if (!token || !repo) throw new Error("Set GITHUB_BOT_TOKEN in .env, and TEST_REPO=owner/name");
const headers = { authorization: `Bearer ${token}`, "user-agent": "clank-repo" };
const me = (await (await fetch("https://api.github.com/user", { headers })).json()) as { login?: string };
if (!me.login) throw new Error("GitHub refused the token");
const API = "https://api.github.com";
const target = await new GitHub(API, token).repo(repo);

/** GitHub never notifies an account that mentions itself, so in the bot's own repo we read new comments directly. */
class OwnRepo extends GitHub {
  private since = new Date(Date.now() - 3_600_000).toISOString(); // also picks up the last hour
  override async mentions(): Promise<Mention[]> {
    const [comments, opened] = await Promise.all([
      this.all<{ issue_url: string }>(`/repos/${target.full_name}/issues/comments?since=${this.since}`),
      this.all<{ number: number }>(`/repos/${target.full_name}/issues?state=all&since=${this.since}`),
    ]);
    const issues = new Set([...comments.map((c) => Number(c.issue_url.split("/").pop())), ...opened.map((i) => i.number)]);
    return [...issues].map((issue) => ({ threadId: "", repo: target.full_name, issue, since: this.since }));
  }
  override markRead = async () => {};
}
const own = target.owner.login.toLowerCase() === me.login.toLowerCase();
const github = own ? new OwnRepo(API, token) : new GitHub(API, token);

const s = await startStack({
  port: Number(process.env.PORT ?? 8787), log: (t) => console.log("bot:", t),
  live: { github, handle: me.login, repo: target.full_name },
});
s.gh.signedIn = target.owner; // the pretend sign-in on the local site
process.on("SIGINT", () => { s.stop(); process.exit(0); });
console.log(`Listening as @${me.login} in ${target.full_name} only. Site: ${s.site}`);
for (;;) {
  await s.bot.tick().catch((e: Error) => console.error("bot:", e.message));
  await s.feed.refresh().catch((e: Error) => console.error("feed:", e.message));
  await new Promise((r) => setTimeout(r, 15_000));
}
