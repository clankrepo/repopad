// Builds the bot and the site from environment variables.
import { Keypair, PublicKey } from "@solana/web3.js";
import { isAddress, isHex } from "viem";
import { Bot } from "./bot.ts";
import { BankrChain, ClankerChain, PonsChain, type Pad } from "./chain.ts";
import { Feed } from "./feed.ts";
import { GitHub } from "./github.ts";
import { Launchpads } from "./launchpads.ts";
import { Logos } from "./logo.ts";
import { brief } from "./log.ts";
import { Prices } from "./prices.ts";
import { PumpPad } from "./pumpfun.ts";
import { OwnPad } from "./meteora.ts";
import { solanaRpc } from "./solana.ts";
import { StonkPad } from "./stonkfun.ts";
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
  const pads: Pad[] = [new ClankerChain(need("BASE_RPC_URL"), pad, key, store)];
  // Bankr is switched on by its contract address too. It shares Base and the bot's wallet with Clanker.
  const bankrPad = env.BANKR_PAD_ADDRESS?.trim() || null;
  if (bankrPad !== null) {
    if (!isAddress(bankrPad)) throw new Error("BANKR_PAD_ADDRESS isn't an address");
    const id = need("BANKR_LAUNCHPAD_ID");
    if (!/^[1-9]\d{0,18}$/.test(id)) throw new Error("BANKR_LAUNCHPAD_ID isn't a launchpad number");
    pads.push(new BankrChain(need("BASE_RPC_URL"), bankrPad, BigInt(id), key, store, env.BANKR_FORK === "1"));
  }
  if (ponsPad !== null) pads.push(new PonsChain(need("PONS_RPC_URL"), ponsPad, key, store));
  // StonkFun and pump.fun are switched on by the bot's Solana key. A limit of 0 pauses launches and still lets owners collect.
  if (env.SOLANA_BOT_KEY?.trim()) {
    const address = (k: string) => { try { return new PublicKey(need(k)); } catch { throw new Error(`Set ${k} to a Solana address`); } };
    let bot: Keypair;
    try { bot = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env.SOLANA_BOT_KEY))); } catch { throw new Error("SOLANA_BOT_KEY isn't a Solana key file"); }
    const dailyLimit = Number(env.SOLANA_DAILY_LIMIT?.trim() || 2);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 0) throw new Error("SOLANA_DAILY_LIMIT isn't a whole number");
    const admin = address("SOLANA_ADMIN"), treasury = address("SOLANA_TREASURY");
    if (admin.equals(bot.publicKey)) throw new Error("SOLANA_ADMIN must not be the bot");
    const rpc = solanaRpc(need("SOLANA_RPC_URL")), o = { admin, treasury, dailyLimit };
    pads.push(new StonkPad(rpc, bot, store, { ...o, api: env.STONKFUN_API }), new PumpPad(rpc, bot, store, o));
    // our own launchpad is switched on by its settings account
    if (env.LAUNCHPAD_CONFIG?.trim()) pads.push(new OwnPad(rpc, bot, store, { ...o, config: address("LAUNCHPAD_CONFIG") }));
  }
  const chain = new Launchpads(pads, env.SET_ASIDE, env.EXTRA_LAUNCH);
  const avatars = env.AVATARS ?? "https://avatars.githubusercontent.com";
  const gh = new GitHub(api, need("GITHUB_BOT_TOKEN"));
  const web = env.GITHUB_WEB ?? "https://github.com";
  const logos = new Logos(store, { web, hidden: env.HIDDEN_LOGOS });
  const feed = new Feed(chain, gh, store, logos, env.DEX_API, env.HIDDEN_COINS);
  const bot = new Bot(gh, chain, store, logos, {
    handle, site, avatars, testRepo: env.TEST_REPO?.trim() || undefined, log: (s) => console.log("bot:", s), coins: () => feed.list(),
  });
  const site_ = handler(chain, feed, store, logos, new Prices(store, env.GECKO_API), {
    site, handle, secret,
    avatars,
    oauth: {
      clientId: need("GITHUB_CLIENT_ID"), clientSecret: need("GITHUB_CLIENT_SECRET"),
      web, api,
    },
  });
  /** Finishes withdrawals that had to wait. Every 10 minutes is enough. */
  const settle = async () => {
    for (const p of pads) if (p.settle && (await store.once(`settle:${p.id}`, 600_000))) await p.settle();
  };
  return { bot, feed, settle, handle: site_, brief };
}
