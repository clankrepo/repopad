// npm run watch: Telegram alerts. Needs PAD_ADDRESS, START_BLOCK, BASE_RPC_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
import { createPublicClient, isAddress } from "viem";
import { base } from "viem/chains";
import { rpc } from "./rpc.ts";
import { Telegram } from "./telegram.ts";
import { Watcher } from "./watcher.ts";

const need = (k: string) => {
  const v = process.env[k]?.trim();
  if (!v) throw new Error(`Set ${k}`);
  return v;
};
const pad = need("PAD_ADDRESS");
if (!isAddress(pad)) throw new Error("PAD_ADDRESS isn't an address");
const telegram = new Telegram(need("TELEGRAM_BOT_TOKEN"), need("TELEGRAM_CHAT_ID"));
const watcher = new Watcher({
  client: createPublicClient({ chain: base, transport: rpc(need("BASE_RPC_URL"), 20_000) }),
  pad, startBlock: BigInt(need("START_BLOCK")), send: telegram.send,
  stateFile: process.env.WATCH_STATE_FILE ?? "data/watch.json", log: (s) => console.error("watch:", s),
});
console.log(`Watching ${pad}`);
for (;;) {
  await watcher.tick();
  await new Promise((r) => setTimeout(r, 30_000));
}
