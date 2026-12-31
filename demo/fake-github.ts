// A local stand-in for github.com and api.github.com, for the demo and tests. Nothing here touches the real GitHub.
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Comment, Repo } from "../server/github.ts";

type User = { id: number; login: string; type: string };
type Thread = { id: string; repo: string; issue: number; last_read_at: string | null; unread: boolean };

export class FakeGitHub {
  bot: User = { id: 9001, login: "ClankRepo", type: "User" };
  repos = new Map<string, Repo>();
  comments: (Comment & { repo: string; issue: number })[] = [];
  threads: Thread[] = [];
  openings = new Map<string, Comment>();
  editedNodes = new Set<string>();
  /** Pictures attached to comments, by id. */
  assets = new Map<string, Buffer>();
  weeks = new Map<string, number[]>();
  /** Who is signed in to the pretend github.com. */
  signedIn: User | null = null;
  failReplies = 0;
  /** Repos without a single commit. */
  empty = new Set<string>();
  /** What GitHub says about an issue, by its permanent id. null: it is gone. */
  issues = new Map<string, { state: string; repoId: number; closer: unknown } | null>();
  people: User[] = [];
  private codes = new Map<string, { user: User; challenge: string }>();
  private tokens = new Map<string, User>();
  private ids = 1000;
  private server: Server;
  url = "";

  constructor() {
    this.server = createServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      const url = new URL(req.url!, "http://x");
      const send = (status: number, v?: unknown, headers = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(v === undefined ? "" : JSON.stringify(v));
      };
      const at = `${req.method} ${url.pathname}`;
      const token = (req.headers.authorization ?? "").replace("Bearer ", "");

      if (at === "GET /login/oauth/authorize") {
        if (!this.signedIn) return send(401);
        const code = randomUUID();
        this.codes.set(code, { user: this.signedIn, challenge: url.searchParams.get("code_challenge")! });
        const back = new URL(url.searchParams.get("redirect_uri")!);
        back.searchParams.set("code", code);
        back.searchParams.set("state", url.searchParams.get("state")!);
        return send(302, undefined, { location: back.href });
      }
      if (at === "POST /login/oauth/access_token") {
        const b = JSON.parse(raw);
        const c = this.codes.get(b.code);
        this.codes.delete(b.code);
        const ok = c && createHash("sha256").update(b.code_verifier).digest("base64url") === c.challenge && b.client_secret === "demo-secret";
        if (!ok) return send(200, { error: "bad_verification_code" });
        const t = randomUUID();
        this.tokens.set(t, c.user);
        return send(200, { access_token: t });
      }
      if (at === "GET /user") return this.tokens.has(token) ? send(200, this.tokens.get(token)) : send(401, {});
      const asset = /^GET \/user-attachments\/assets\/(.+)$/.exec(at);
      if (asset) {
        const b = this.assets.get(asset[1]!);
        res.writeHead(b ? 200 : 404, { "content-type": "text/html" });
        return res.end(b);
      }
      const avatar = /^GET \/u\/(\d+)$/.exec(at);
      if (avatar) {
        const hue = (Number(avatar[1]) * 47) % 360;
        res.writeHead(200, { "content-type": "image/svg+xml" });
        return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="hsl(${hue} 70% 82%)"/><path d="M2 2h1v1h2V2h1v3H5v1H3V5H2z" fill="hsl(${hue} 60% 32%)"/></svg>`);
      }

      if (token !== "bot-token") return send(401, {});
      if (at === "GET /user/issues") {
        const since = Date.parse(url.searchParams.get("since")!);
        const news = new Map<string, unknown>();
        for (const c of [...this.comments, ...[...this.openings].map(([k, c]) => ({ ...c, repo: k.split("#")[0]!, issue: Number(k.split("#")[1]) }))]) {
          if (Date.parse(c.updated_at) >= since) news.set(`${c.repo}#${c.issue}`, { number: c.issue, repository: this.repos.get(c.repo) });
        }
        return send(200, url.searchParams.get("page") !== "1" ? [] : [...news.values()]);
      }
      if (at === "GET /notifications") {
        return send(200, url.searchParams.get("page") !== "1" ? [] : this.threads.filter((t) => t.unread).map((t) => ({
          id: t.id, reason: "mention", last_read_at: t.last_read_at,
          subject: { url: `${this.url}/repos/${t.repo}/issues/${t.issue}`, type: "Issue" },
          repository: { full_name: t.repo, private: this.repos.get(t.repo)!.private },
        })));
      }
      let m = /^PATCH \/notifications\/threads\/(.+)$/.exec(at);
      if (m) {
        const t = this.threads.find((x) => x.id === m![1])!;
        t.unread = false;
        t.last_read_at = new Date().toISOString();
        return send(205);
      }
      m = /^(GET|POST) \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(at);
      if (m) {
        const [, method, repo, issue] = m;
        if (method === "POST") {
          if (this.failReplies > 0) { this.failReplies--; return send(502, {}); }
          return send(201, this.add(repo!, Number(issue), this.bot, JSON.parse(raw).body));
        }
        const since = Date.parse(url.searchParams.get("since") ?? "1970-01-01");
        return send(200, url.searchParams.get("page") !== "1" ? [] : this.comments.filter((c) => c.repo === repo && c.issue === Number(issue) && Date.parse(c.updated_at) >= since));
      }
      m = /^GET \/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(at);
      if (m) { const o = this.opening(m[1]!, Number(m[2])); return send(200, { state: this.issues.get(o.node_id)?.state.toLowerCase() ?? "open", ...o }); }
      if (at === "POST /graphql") {
        const { query, variables: { id, name } } = JSON.parse(raw);
        if (name) {
          return send(200, { data: { repository: { releases: { nodes: [{ name: "", tagName: "v1.0", publishedAt: "2026-12-01T00:00:00Z", isDraft: false, url: "https://github.com/x/y/releases/tag/v1.0" }, { name: "secret", publishedAt: null, isDraft: true, url: "" }] },
            defaultBranchRef: { target: { history: { nodes: [{ messageHeadline: "Fix the build", committedDate: "2026-12-02T00:00:00Z", url: "https://github.com/x/y/commit/a", author: { name: "Ada", user: { login: "ada" } } }] } } } } } });
        }
        if (query.includes("CLOSED_EVENT")) {
          const i = this.issues.get(id);
          if (!i) return send(200, { data: { node: null }, errors: [{ type: "NOT_FOUND" }] });
          return send(200, { data: { node: { state: i.state, repository: { databaseId: i.repoId }, timelineItems: { nodes: i.closer === undefined ? [] : [{ closer: i.closer }] } } } });
        }
        const known = [...this.comments, ...this.openings.values()].some((x) => x.node_id === id) || id === "I1";
        return send(200, { data: { node: known ? { lastEditedAt: this.editedNodes.has(id) ? new Date().toISOString() : null } : null } });
      }
      m = /^GET \/repos\/([^/]+\/[^/]+)\/issues\/comments\/(\d+)$/.exec(at);
      if (m) {
        const c = this.comments.find((x) => x.id === Number(m![2]));
        return c ? send(200, c) : send(404, {});
      }
      m = /^GET \/repos\/([^/]+\/[^/]+)\/commits$/.exec(at);
      if (m) return this.empty.has(m[1]!) ? send(409, { message: "Git Repository is empty." }) : send(200, [{ sha: "a" }]);
      m = /^GET \/users\/([^/]+)$/.exec(at);
      if (m) {
        const u = this.people.find((x) => x.login.toLowerCase() === m![1]!.toLowerCase());
        return u ? send(200, u) : send(404, {});
      }
      m = /^GET \/repositories\/(\d+)$/.exec(at);
      if (m) {
        const r = [...this.repos.values()].find((x) => x.id === Number(m![1]));
        return r ? send(200, r) : send(404, {});
      }
      m = /^GET \/repos\/([^/]+\/[^/]+)\/stats\/participation$/.exec(at);
      if (m) {
        const w = this.weeks.get(m[1]!);
        return w ? send(200, { all: w }) : send(202, {});
      }
      m = /^GET \/repos\/([^/]+\/[^/]+)$/.exec(at);
      if (m) return this.repos.has(m[1]!) ? send(200, this.repos.get(m[1]!)) : send(404, {});
      send(404, {});
    });
  }

  async listen(port = 0) {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this;
  }
  close = () => { this.server.closeAllConnections(); this.server.close(); };

  addRepo(owner: User, name: string, id: number, over: Partial<Repo> = {}) {
    const r: Repo = {
      id, name, full_name: `${owner.login}/${name}`, private: false, fork: false, archived: false, size: 120,
      created_at: "2024-03-01T00:00:00Z", owner, ...over,
    };
    this.repos.set(r.full_name, r);
    return r;
  }
  private add(repo: string, issue: number, user: User, body: string, over: Partial<Comment> = {}) {
    const now = new Date().toISOString().replace(/\.\d+Z/, "Z");
    const id = ++this.ids;
    const c = { id, node_id: `C${id}`, repo, issue, body, user, created_at: now, updated_at: now, performed_via_github_app: null, ...over };
    this.comments.push(c);
    return c;
  }
  private opening(repo: string, issue: number): Comment {
    const old = "2024-04-01T00:00:00Z";
    return this.openings.get(`${repo}#${issue}`) ??
      { id: 1, node_id: "I1", body: null as unknown as string, user: this.repos.get(repo)!.owner, created_at: old, updated_at: old };
  }
  /** Someone opens an issue with this text. */
  open(repo: string, issue: number, user: User, body: string, over: Partial<Comment> = {}) {
    const now = new Date().toISOString().replace(/\.\d+Z/, "Z");
    const id = ++this.ids;
    this.openings.set(`${repo}#${issue}`, { id, node_id: `I${id}`, body, user, created_at: now, updated_at: now, ...over });
    this.threads.push({ id: String(this.threads.length + 1), repo, issue, last_read_at: null, unread: true });
    return this.openings.get(`${repo}#${issue}`)!;
  }
  /** Someone comments. A mention of the bot makes the thread unread, as on GitHub. */
  say(repo: string, issue: number, user: User, body: string, over: Partial<Comment> = {}) {
    const c = this.add(repo, issue, user, body, over);
    if (user !== this.bot && body.toLowerCase().includes("@" + this.bot.login.toLowerCase())) {
      const t = this.threads.find((x) => x.repo === repo && x.issue === issue);
      if (t) t.unread = true;
      else this.threads.push({ id: String(this.threads.length + 1), repo, issue, last_read_at: null, unread: true });
    }
    return c;
  }
  replies = (repo: string, issue = 1) => this.comments.filter((c) => c.repo === repo && c.issue === issue && c.user === this.bot).map((c) => c.body);
}
