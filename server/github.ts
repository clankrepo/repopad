// The few GitHub REST calls the bot and the feed and collect page need.

export type Repo = {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  disabled?: boolean;
  size: number;
  created_at: string;
  owner: { id: number; login: string; type: string };
  description?: string | null;
  language?: string | null;
  stargazers_count?: number;
  pushed_at?: string;
};
export type Comment = {
  id: number;
  body: string;
  node_id: string;
  created_at: string;
  updated_at: string;
  /** Only set by `comment` and `opening`. */
  edited?: boolean;
  user: { id: number; login: string; type: string } | null;
  performed_via_github_app?: unknown;
};
export type Mention = { threadId: string; repo: string; issue: number; since: string | null };
type Notification = {
  id: string;
  reason: string;
  last_read_at: string | null;
  subject: { url: string | null; type: string };
  repository: { full_name: string; private: boolean };
};

/** What a pull request did to an issue. */
export type Closed = { repoId: number; open: boolean; by: { number: number; author: { id: number; login: string } | null } | null };
export type News = { releases: { name: string; at: string; url: string }[]; commits: { title: string; at: string; url: string; by: string }[] };
const PR = "number merged repository{databaseId} author{login ... on User{databaseId}}";
type Pull = { number?: number; merged?: boolean; repository?: { databaseId: number }; author?: { login: string; databaseId?: number } | null };

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export class GitHub {
  private api: string;
  private token: string;
  constructor(api: string, token: string) {
    this.api = api.replace(/\/$/, "");
    this.token = token;
  }

  protected async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(this.api + path, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.token}`,
        "user-agent": "clank-repo",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new GitHubError(r.status, `GitHub ${method} ${path.split("?")[0]} answered ${r.status}`);
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  protected async all<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 10; page++) {
      const part = await this.call<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=50&page=${page}`);
      out.push(...part);
      if (part.length < 50) break;
    }
    return out;
  }

  /** Unread threads in public repos where someone mentioned the bot. */
  async mentions(): Promise<Mention[]> {
    const list = await this.all<Notification>("/notifications?participating=true");
    return list.flatMap((n) => {
      const issue = /\/(?:issues|pulls)\/(\d+)$/.exec(n.subject.url ?? "")?.[1];
      if (n.reason !== "mention" || n.repository.private || !issue || !REPO.test(n.repository.full_name)) return [];
      return [{ threadId: n.id, repo: n.repository.full_name, issue: Number(issue), since: n.last_read_at }];
    });
  }

  /** Threads in the bot's own public repos with news since then. GitHub never notifies an account about its own words. */
  async own(handle: string, since: string): Promise<Mention[]> {
    const list = await this.all<{ number: number; repository: Repo }>(`/user/issues?filter=all&state=all&since=${encodeURIComponent(since)}`);
    return list
      .filter((i) => i.repository.owner.login.toLowerCase() === handle.toLowerCase() && !i.repository.private && REPO.test(i.repository.full_name))
      .map((i) => ({ threadId: "", repo: i.repository.full_name, issue: i.number, since }));
  }

  comments(repo: string, issue: number, since: string | null) {
    return this.all<Comment>(`/repos/${repo}/issues/${issue}/comments${since ? `?since=${encodeURIComponent(since)}` : ""}`);
  }
  /**
   * When GitHub last saw the text edited. REST's `updated_at` can't answer that: it has one-second steps, so a quick
   * edit is invisible, and on issues it moves with every reply. Always asked after the text is read, so an edit in
   * between is caught.
   */
  private async withEdits(c: Comment): Promise<Comment> {
    const g = await this.call<{ data?: { node?: { lastEditedAt?: string | null } } }>("POST", "/graphql", {
      query: "query($id:ID!){node(id:$id){... on IssueComment{lastEditedAt} ... on Issue{lastEditedAt} ... on PullRequest{lastEditedAt}}}",
      variables: { id: c.node_id },
    });
    const edited = g.data?.node?.lastEditedAt;
    if (edited === undefined) throw new Error("GitHub didn't say whether the text was edited");
    return { ...c, body: c.body ?? "", edited: edited !== null };
  }
  comment = async (repo: string, id: number) =>
    this.withEdits(await this.call<Comment>("GET", `/repos/${repo}/issues/comments/${id}`));
  /** An issue's (or pull request's) own text, shaped like a comment with a negative id. */
  async opening(repo: string, issue: number): Promise<Comment> {
    const i = await this.withEdits(await this.call<Comment>("GET", `/repos/${repo}/issues/${issue}`));
    return { ...i, id: -i.id };
  }
  issue = (repo: string, n: number) => this.call<{ node_id: string; state: string; pull_request?: unknown }>("GET", `/repos/${repo}/issues/${n}`);
  /** A person's account, or null if there's none with that name. */
  async person(login: string): Promise<{ id: number; login: string } | null> {
    try {
      const u = await this.call<{ id: number; login: string; type: string }>("GET", `/users/${encodeURIComponent(login)}`);
      return u.type === "User" ? { id: u.id, login: u.login } : null;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }
  private async ask<T>(query: string, variables: object): Promise<T | null> {
    const g = await this.call<{ data?: T | null; errors?: { type?: string }[] }>("POST", "/graphql", { query, variables });
    if (g.errors?.some((e) => e.type !== "NOT_FOUND")) throw new Error("GitHub couldn't answer a question");
    return g.errors ? null : g.data ?? null;
  }
  /** Whether an issue is closed, and by which merged pull request. null if it's gone or can't be seen. */
  async closed(node: string): Promise<Closed | null> {
    const d = await this.ask<{ node: { state: string; repository: { databaseId: number }; timelineItems: { nodes: ({ closer: (Pull & { associatedPullRequests?: { nodes: Pull[] } }) | null } | null)[] } } | null }>(
      `query($id:ID!){node(id:$id){... on Issue{state repository{databaseId} timelineItems(last:1,itemTypes:[CLOSED_EVENT]){nodes{... on ClosedEvent{closer{... on PullRequest{${PR}} ... on Commit{associatedPullRequests(first:5){nodes{${PR}}}}}}}}}}}`, { id: node });
    if (!d?.node?.repository) return null;
    const repoId = d.node.repository.databaseId, open = d.node.state !== "CLOSED", closer = d.node.timelineItems.nodes[0]?.closer;
    const pr = [closer, ...(closer?.associatedPullRequests?.nodes ?? [])].find((p) => p?.merged && p.repository?.databaseId === repoId);
    const a = pr?.author;
    return { repoId, open, by: open || !pr ? null : { number: pr.number!, author: a?.databaseId ? { id: a.databaseId, login: a.login } : null } };
  }
  /** The newest releases, and commits on the main branch. */
  async news(repo: string): Promise<News | null> {
    const [owner, name] = repo.split("/");
    const d = await this.ask<{ repository: any }>(
      "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){releases(first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{name tagName publishedAt isDraft url}} defaultBranchRef{target{... on Commit{history(first:30){nodes{messageHeadline committedDate url author{name user{login}}}}}}}}}",
      { owner, name });
    if (!d?.repository) return null;
    const cut = (x: unknown, n: number) => String(x ?? "").slice(0, n);
    return {
      releases: d.repository.releases.nodes.filter((r: any) => !r.isDraft && r.publishedAt).slice(0, 5).map((r: any) => ({ name: cut(r.name || r.tagName, 80), at: r.publishedAt, url: r.url })),
      commits: (d.repository.defaultBranchRef?.target?.history?.nodes ?? []).map((c: any) => ({ title: cut(c.messageHeadline, 120), at: c.committedDate, url: c.url, by: cut(c.author?.user?.login ?? c.author?.name, 40) })),
    };
  }
  repo = (repo: string) => this.call<Repo>("GET", `/repos/${repo}`);
  /** GitHub's `size` can say 0 for a repo that has files, so ask for a commit. An empty repo answers 409. */
  async isEmpty(repo: string): Promise<boolean> {
    try {
      return (await this.call<unknown[]>("GET", `/repos/${repo}/commits?per_page=1`)).length === 0;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 409) return true;
      throw e;
    }
  }
  /** By permanent id, so it still finds a renamed repo. */
  repoById = (id: number) => this.call<Repo>("GET", `/repositories/${id}`);
  /** The last 52 weeks, or null while GitHub is still counting. */
  async weeklyCommits(repo: string): Promise<number[] | null> {
    const v = await this.call<{ all?: number[] } | undefined>("GET", `/repos/${repo}/stats/participation`);
    return Array.isArray(v?.all) && v.all.length ? v.all.slice(-52).map(Number) : null;
  }
  reply = (repo: string, issue: number, body: string) =>
    this.call<Comment>("POST", `/repos/${repo}/issues/${issue}/comments`, { body });
  markRead = (threadId: string) => this.call<void>("PATCH", `/notifications/threads/${encodeURIComponent(threadId)}`);
}
