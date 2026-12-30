// Builds the bot and the site from environment variables.
import { isAddress, isHex } from "viem";
import { Bot } from "./bot.ts";
import { ClankerChain, PonsChain, type Chain } from "./chain.ts";
import { Feed } from "./feed.ts";
import { GitHub } from "./github.ts";
import { Launchpads } from "./launchpads.ts";
import { Logos } from "./logo.ts";
import { brief } from "./log.ts";
import { FileStore, RedisStore, type Store } from "./store.ts";
import { handler } from "./web.ts";

export function setup(env: NodeJS.ProcessEnv, serverless: boolean) {
  const need = (k: string) => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`Set ${k}`);
    return v;
  };
  const pad = need("PAD_ADDRESS");
  const key = need("BOT_PRIVATE_KEY");
  const secret = need("SESSION_SECRET");
  if (!isAddress(pad)) throw new Error("PAD_ADDRESS isn't an address");
  if (!isHex(key) || key.length !== 66) throw new Error("BOT_PRIVATE_KEY isn't a private key");
  if (secret.length < 32) throw new Error("SESSION_SECRET needs at least 32 characters");

  // Vercel's Upstash integration sets the KV_ names
  const redis = (env.REDIS_REST_URL || env.KV_REST_API_URL)?.trim();
  const redisToken = env.REDIS_REST_URL ? "REDIS_REST_TOKEN" : "KV_REST_API_TOKEN";
  if (serverless && !redis) throw new Error("Set REDIS_REST_URL or KV_REST_API_URL: a file can't be shared between serverless runs");
  const store: Store = redis ? new RedisStore(redis, need(redisToken)) : new FileStore(env.STATE_FILE ?? "data/bot.json");

  const site = need("SITE_URL").replace(/\/$/, "");
  const handle = need("BOT_HANDLE");
  const api = env.GITHUB_API ?? "https://api.github.com";
  // Pons is switched on by its contract address
  const ponsPad = env.PONS_PAD_ADDRESS?.trim() || null;
  if (ponsPad !== null && !isAddress(ponsPad)) throw new Error("PONS_PAD_ADDRESS isn't an address");
  const pads: Chain[] = [new ClankerChain(need("BASE_RPC_URL"), pad, key, store)];
  if (ponsPad !== null) pads.push(new PonsChain(need("PONS_RPC_URL"), ponsPad, key, store));
  const chain = new Launchpads(pads);
  const avatars = env.AVATARS ?? "https://avatars.githubusercontent.com";
  const gh = new GitHub(api, need("GITHUB_BOT_TOKEN"));
  const web = env.GITHUB_WEB ?? "https://github.com";
  const logos = new Logos(store, { web, hidden: env.HIDDEN_LOGOS });
  const feed = new Feed(chain, gh, store, logos, env.DEX_API);
  const bot = new Bot(gh, chain, store, logos, {
    handle, site, avatars, testRepo: env.TEST_REPO?.trim() || undefined, log: (s) => console.log("bot:", s),
  });
  const site_ = handler(chain, feed, store, logos, {
    site, handle, secret,
    avatars,
    oauth: {
      clientId: need("GITHUB_CLIENT_ID"), clientSecret: need("GITHUB_CLIENT_SECRET"),
      web, api,
    },
  });
  return { bot, feed, handle: site_, brief };
}
