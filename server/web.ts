import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { aboutOf, savedAbout } from "./about.ts";
import { drawBadge } from "./badge.ts";
import type { Coin } from "./chain.ts";
import type { Feed } from "./feed.ts";
import { brief } from "./log.ts";
import type { Launchpads } from "./launchpads.ts";
import { describe, PADS, type PadId } from "./pads.ts";
import type { Prices } from "./prices.ts";
import { open, seal } from "./session.ts";
import type { Logos } from "./logo.ts";
import type { Store } from "./store.ts";

export type WebConfig = {
  site: string; handle: string; secret: string; avatars: string;
  oauth: { clientId: string; clientSecret: string; web: string; api: string };
};
type User = { id: number; login: string };

/** Whether this account launched the coin, or gets a share of it. */
const has = (c: Coin, id: number) => c.accountId === String(id) || !!c.due?.[id] || !!c.split?.some((p) => p.id === id) || c.waiting?.who === String(id);

/** Public data: a CDN may answer for 10 seconds, so traffic doesn't turn into RPC calls. */
const SHARED = "public, max-age=0, s-maxage=10";
const ROOT = new URL("../", import.meta.url);
export const FILES: Record<string, [string, string]> = {
  "/": ["web/index.html", "text/html; charset=utf-8"],
  "/app.js": ["web/app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["web/styles.css", "text/css; charset=utf-8"],
  "/icon.svg": ["web/icon.svg", "image/svg+xml"],
  "/display.woff2": ["node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2", "font/woff2"],
  "/mono.woff2": ["node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2", "font/woff2"],
};
export const headers = (avatars: string, secure: boolean): Record<string, string> => ({
  "content-security-policy":
    `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; ` +
    `img-src 'self' ${new URL(avatars).origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  ...(secure ? { "strict-transport-security": "max-age=31536000" } : {}),
});
class Refuse extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function handler(chain: Launchpads, feed: Feed, store: Store, logos: Logos, prices: Prices, cfg: WebConfig) {
  const secure = cfg.site.startsWith("https:");
  const prefix = secure ? "__Host-" : "";
  const cookie = (name: string, value: string, maxAge: number) =>
    `${prefix}${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  const cookies = (req: IncomingMessage) =>
    Object.fromEntries((req.headers.cookie ?? "").split(/;\s*/).map((c) => {
      const i = c.indexOf("=");
      return [c.slice(0, i), c.slice(i + 1)];
    }));
  const user = (req: IncomingMessage) => open<User>(cfg.secret, "session", cookies(req)[prefix + "session"]);
  const always = headers(cfg.avatars, secure);

  /** The bot pays the gas, so each account can only ask it for one transaction a minute. */
  async function throttle(key: string) {
    if (!(await store.once(`asked:${key}`, 60_000))) throw new Refuse(429, "Please wait a minute and try again.");
  }

  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    if (req.headers.origin !== cfg.site || !req.headers["content-type"]?.startsWith("application/json")) {
      throw new Refuse(403, "Request refused.");
    }
    let text = "";
    for await (const part of req) {
      text += part;
      if (text.length > 2_000) throw new Refuse(413, "Too large.");
    }
    try {
      const v = JSON.parse(text);
      if (v && typeof v === "object") return v;
    } catch {}
    throw new Refuse(400, "Bad request.");
  }

  async function githubUser(code: string, verifier: string): Promise<User> {
    const t = await fetch(`${cfg.oauth.web}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: cfg.oauth.clientId, client_secret: cfg.oauth.clientSecret, code,
        redirect_uri: `${cfg.site}/auth/callback`, code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const { access_token } = (await t.json()) as { access_token?: string };
    if (!access_token) throw new Refuse(400, "GitHub sign-in failed. Please try again.");
    const r = await fetch(`${cfg.oauth.api}/user`, {
      headers: { authorization: `Bearer ${access_token}`, "user-agent": "clank-repo" },
      signal: AbortSignal.timeout(15_000),
    });
    const u = (await r.json()) as Partial<User>;
    if (!r.ok || !Number.isSafeInteger(u.id) || !u.login) throw new Refuse(400, "GitHub sign-in failed. Please try again.");
    return { id: u.id!, login: u.login };
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const json = (v: unknown, cache = "no-store") => {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": cache });
      res.end(JSON.stringify(v));
    };
    const redirect = (to: string, set: string[]) => {
      res.writeHead(302, { location: to, "set-cookie": set, "cache-control": "no-store" });
      res.end();
    };
    const at = `${req.method} ${url.pathname}`;

    const file = req.method === "GET" ? FILES[url.pathname] : undefined;
    if (file) {
      const data = await readFile(new URL(file[0], ROOT));
      res.writeHead(200, { "content-type": file[1], "cache-control": file[1] === "font/woff2" ? "public, max-age=604800" : "no-cache" });
      return res.end(data);
    }
    if (at === "GET /api/config") return json({ handle: cfg.handle, avatars: cfg.avatars, pads: Object.fromEntries(chain.all.map((c) => [c.id, PADS[c.id]])) });
    if (at === "GET /api/coins") return json(await feed.list(), SHARED);

    const one = /^GET \/api\/coin\/(\d{1,15})\/([a-z]{1,12})$/.exec(at);
    if (one) {
      const c = (await feed.list()).find((x) => x.repoId === one[1] && x.pad === one[2]);
      if (!c) throw new Refuse(404, "No coin for this repo.");
      const [news, history, earned] = await Promise.all([feed.news(c.repoId), prices.history(c.pad, c.repoId, c.market?.pool, c.launchedAt), feed.earned(c)]);
      return json({ ...news, history, earned }, SHARED);
    }

    const badge = /^GET \/badge\/(\d{1,15})(?:\/([a-z]{1,12}))?\.svg$/.exec(at);
    if (badge) {
      const these = (await feed.list()).filter((x) => x.repoId === badge[1] && (!badge[2] || x.pad === badge[2]));
      const c = these.find((x) => !x.hidden) ?? these[0];
      if (!c) throw new Refuse(404, "No coin for this repo.");
      // GitHub's picture proxy keeps it as long as this says
      res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=300, s-maxage=60" });
      return res.end(drawBadge(c, await feed.earned(c)));
    }

    const meta = /^GET \/meta\/(\d{1,15})(?:\/([a-z]{1,12}))?$/.exec(at);
    if (meta) {
      const pad = meta[2] && Object.hasOwn(PADS, meta[2]) ? (meta[2] as PadId) : undefined;
      if (meta[2] && !pad) throw new Refuse(404, "No coin for this repo.");
      const all = await savedAbout(store);
      const every = (await chain.coins(true)).filter((x) => x.repoId === meta[1] && (!pad || x.pad === pad));
      // the address without a launchpad belongs to coins from before each had its own
      const older = every.filter((x) => pad || !all[`${x.pad}:${x.repoId}`]), these = older.length ? older : every;
      const aside = these.find((x) => chain.isAside(x.pad, x.repoId));
      // Pons never asks here, so after a mistake is set aside this still answers for the coin that does
      const c = these.find((x) => x !== aside && x.pad !== "pons") ?? (await chain.planned(meta[1]!, pad)) ?? aside ?? these[0];
      if (!c) throw new Refuse(404, "No coin for this repo.");
      const [facts, plan] = await Promise.all([feed.about(c.repoId), chain.planned(c.repoId, pad)]);
      const own = (pad ? aboutOf(all, pad, c.repoId) : all[c.repoId] ?? ("pad" in c ? all[`${c.pad}:${c.repoId}`] : undefined)) ?? {}, repo = `https://github.com/${c.repo}`;
      const links = { website: own.website ?? repo, ...(own.x ? { twitter: own.x } : {}), ...(own.telegram ? { telegram: own.telegram } : {}) };
      return json({
        name: c.name, symbol: c.symbol, image: (await logos.ids()).has(c.repoId) ? `${cfg.site}/logo/${c.repoId}` : `${cfg.avatars}/u/${c.accountId}`,
        description: !own.description && facts === null && plan?.description ? plan.description : describe(c.repo, own.description ?? facts),
        external_link: links.website, external_url: links.website, // Clanker's word for it, then Solana's
        extensions: links, properties: { links }, // where StonkFun looks
        ...links, // and pump.fun
      }, SHARED);
    }

    const logo = /^GET \/logo\/(\d{1,15})$/.exec(at);
    if (logo) {
      // only for launched coins, so nobody can use the site to host pictures
      const id = logo[1]!;
      const pic = await logos.get(id);
      // a launchpad may ask seconds after the launch, before the coin list here is fresh
      const known = pic && ((await chain.coins(true)).some((x) => x.repoId === id) || (await chain.planned(id)) || (await chain.find(Number(id))));
      if (!known) throw new Refuse(404, "No logo for this coin.");
      res.writeHead(200, { "content-type": pic.type, "cache-control": "public, max-age=3600, s-maxage=86400" });
      return res.end(pic.bytes);
    }

    if (at === "GET /auth/login") {
      const state = randomBytes(16).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const q = new URLSearchParams({
        client_id: cfg.oauth.clientId, redirect_uri: `${cfg.site}/auth/callback`, state, allow_signup: "false",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      });
      return redirect(`${cfg.oauth.web}/login/oauth/authorize?${q}`, [
        cookie("login", seal(cfg.secret, "login", { state, verifier }, 600_000), 600),
      ]);
    }
    if (at === "GET /auth/callback") {
      const login = open<{ state?: string; verifier?: string }>(cfg.secret, "login", cookies(req)[prefix + "login"]);
      const code = url.searchParams.get("code");
      if (!login?.state || !login.verifier || login.state !== url.searchParams.get("state") || !code) {
        return redirect("/#/collect", [cookie("login", "", 0)]);
      }
      const u = await githubUser(code, login.verifier);
      return redirect("/#/collect", [
        cookie("login", "", 0), cookie("session", seal(cfg.secret, "session", u, 3_600_000), 3_600),
      ]);
    }

    if (at === "GET /api/me") {
      const u = user(req);
      if (!u?.id) return json(null);
      const [pads, pics] = await Promise.all([
        // a network that can't be read says so, instead of looking like there's nothing to collect
        Promise.all(chain.all.map(async (c) => {
          try {
            const [coins, payout] = await Promise.all([c.coins(), c.payoutOf(u.id)]);
            return { pad: c.id, payout, coins: coins.filter((x) => has(x, u.id)).map(({ due, ...x }) => ({ ...x, fees: due ? due[u.id] ?? "0" : x.fees, own: x.accountId === String(u.id) })) };
          } catch (e) {
            console.error(`${c.id} account:`, brief(e));
            return { pad: c.id, down: true, payout: null, coins: [] };
          }
        })),
        logos.ids(),
      ]);
      return json({ login: u.login, id: u.id, pads: pads.map((p) => ({ ...p, coins: p.coins.map((c) => ({ ...c, logo: pics.has(c.repoId) })) })) });
    }
    if (at === "POST /api/logout") {
      await body(req);
      res.setHeader("set-cookie", cookie("session", "", 0));
      return json({});
    }
    if (at === "POST /api/payout" || at === "POST /api/collect") {
      const b = await body(req);
      const u = user(req);
      if (!u?.id) throw new Refuse(401, "Please sign in again.");
      const pad = chain.get(b.pad);
      if (!pad) throw new Refuse(400, "Please reload the page and try again.");
      const { name, network, min = 1, decimals, coin: unit } = PADS[pad.id];
      const mine = (await pad.coins()).filter((c) => has(c, u.id));
      if (!mine.length) throw new Refuse(400, `This GitHub account has no coins on ${name} yet.`);
      if (at === "POST /api/payout") {
        const to = typeof b.address === "string" ? await pad.walletAddress(b.address) : null;
        if (!to) throw new Refuse(400, `That isn't a ${network} wallet address.`);
        if (mine.some((c) => c.token.toLowerCase() === to.toLowerCase())) throw new Refuse(400, "That's a coin's address, not a wallet.");
        await throttle(`payout:${pad.id}:${u.id}`);
        await pad.requestPayout(u.id, to);
      } else {
        const coin = mine.find((c) => c.repoId === b.repoId);
        if (!coin) throw new Refuse(400, "That coin isn't yours.");
        if (!(await pad.payoutOf(u.id)).current) throw new Refuse(400, "Your wallet address isn't active yet.");
        if (coin.waiting) throw new Refuse(400, coin.waiting.who === String(u.id) ? "Your last collection is still on its way." : "Someone else is collecting from this coin right now. Please try again in a few minutes.");
        const fees = coin.due ? coin.due[u.id] ?? "0" : coin.fees;
        if (fees === "0") throw new Refuse(400, "There's nothing to collect yet.");
        if (BigInt(fees) < BigInt(min)) throw new Refuse(400, `You can collect from ${min / 10 ** decimals} ${unit}.`);
        await throttle(`collect:${u.id}:${coin.repoId}`);
        await pad.pay(coin.repoId, u.id);
      }
      return json({ payout: await pad.payoutOf(u.id) });
    }
    throw new Refuse(404, "Not found.");
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    for (const [k, v] of Object.entries(always)) res.setHeader(k, v);
    try {
      await route(req, res, new URL(req.url ?? "/", cfg.site));
    } catch (e) {
      const known = e instanceof Refuse;
      if (!known) console.error(req.method, req.url?.split("?")[0], brief(e));
      if (res.headersSent) return res.end();
      res.writeHead(known ? e.status : 500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: known ? e.message : "Something went wrong. Please try again." }));
    }
  };
}
