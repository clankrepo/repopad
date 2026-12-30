// npm run watch: Telegram alerts. Needs PAD_ADDRESS, START_BLOCK, BASE_RPC_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// For Bankr as well: BANKR_PAD_ADDRESS, BANKR_START_BLOCK. For Pons as well: PONS_PAD_ADDRESS, PONS_START_BLOCK, PONS_RPC_URL.
import { createPublicClient, isAddress } from "viem";
import { base, robinhood } from "viem/chains";
import { rpc } from "./rpc.ts";
import { Telegram } from "./telegram.ts";
import { Watcher } from "./watcher.ts";

const need = (k: string) => {
  const v = process.env[k]?.trim();
  if (!v) throw new Error(`Set ${k}`);
  return v;
};
const address = (k: string) => {
  const v = need(k);
  if (!isAddress(v)) throw new Error(`${k} isn't an address`);
  return v;
};
const telegram = new Telegram(need("TELEGRAM_BOT_TOKEN"), need("TELEGRAM_CHAT_ID"));
const log = (s: string) => console.error("watch:", s);
const stateFile = process.env.WATCH_STATE_FILE ?? "data/watch.json";
const watchers = [new Watcher({
  client: createPublicClient({ chain: base, transport: rpc(need("BASE_RPC_URL"), 20_000) }),
  pad: address("PAD_ADDRESS"), startBlock: BigInt(need("START_BLOCK")), send: telegram.send,
  stateFile, log,
})];
if (process.env.BANKR_PAD_ADDRESS?.trim()) {
  watchers.push(new Watcher({
    client: createPublicClient({ chain: base, transport: rpc(need("BASE_RPC_URL"), 20_000) }),
    pad: address("BANKR_PAD_ADDRESS"), on: "bankr", startBlock: BigInt(need("BANKR_START_BLOCK")), send: telegram.send,
    stateFile: `${stateFile}.bankr`, log,
  }));
}
if (process.env.PONS_PAD_ADDRESS?.trim()) {
  watchers.push(new Watcher({
    client: createPublicClient({ chain: robinhood, transport: rpc(need("PONS_RPC_URL"), 20_000) }),
    pad: address("PONS_PAD_ADDRESS"), on: "pons", startBlock: BigInt(need("PONS_START_BLOCK")), send: telegram.send,
    stateFile: `${stateFile}.pons`, log,
  }));
}
console.log(`Watching ${watchers.length} contract(s)`);
for (;;) {
  for (const w of watchers) await w.tick();
  await new Promise((r) => setTimeout(r, 30_000));
}
