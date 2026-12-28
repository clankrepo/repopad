import { isAddress, isHex, type Hex } from "viem";
import { Bot } from "./bot.ts";
import { Chain } from "./chain.ts";
import { GitHub } from "./github.ts";
import { brief } from "./log.ts";
import { web } from "./web.ts";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`Set ${k}`);
  return v;
};
const pad = need("PAD_ADDRESS");
const key = need("BOT_PRIVATE_KEY") as Hex;
const secret = need("SESSION_SECRET");
if (!isAddress(pad)) throw new Error("PAD_ADDRESS isn't an address");
if (!isHex(key) || key.length !== 66) throw new Error("BOT_PRIVATE_KEY isn't a private key");
if (secret.length < 32) throw new Error("SESSION_SECRET needs at least 32 characters");

const site = need("SITE_URL").replace(/\/$/, "");
const handle = need("BOT_HANDLE");
const ghApi = process.env.GITHUB_API ?? "https://api.github.com";
const chain = new Chain(need("BASE_RPC_URL"), pad, key);
const bot = new Bot(new GitHub(ghApi, need("GITHUB_BOT_TOKEN")), chain, {
  handle, site, stateFile: process.env.STATE_FILE ?? "data/bot.json", log: (s) => console.log("bot:", s),
});
const port = Number(process.env.PORT ?? 8787);
web(chain, {
  site, handle, secret,
  avatars: process.env.AVATARS ?? "https://avatars.githubusercontent.com",
  explorer: "https://basescan.org",
  oauth: {
    clientId: need("GITHUB_CLIENT_ID"), clientSecret: need("GITHUB_CLIENT_SECRET"),
    web: process.env.GITHUB_WEB ?? "https://github.com", api: ghApi,
  },
}).listen(port, process.env.HOST ?? "127.0.0.1", () => console.log(`site: ${site} (port ${port})`));

const every = Number(process.env.POLL_MS ?? 20_000);
for (;;) {
  await bot.tick().catch((e) => console.error("bot:", brief(e)));
  await new Promise((r) => setTimeout(r, every));
}
