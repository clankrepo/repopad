// Reads "@bot launch TICKER [Optional name] [on clankrepo | on bankr | on pons | on stonkfun | on pump]", and a picture and details added under it, out of a GitHub comment.
// Also "@bot split @ann 20% @ben 10%", "@bot bounty 0.5 SOL" and "@bot stats".

import { readAbout, type About } from "./about.ts";
import type { PadId } from "./pads.ts";

export type Command = { kind: "launch"; pad: PadId; symbol: string; name?: string; image?: string; about?: About } | { kind: "invalid"; reason: string; example?: string }
  /** No people: stop sharing. */
  | { kind: "split"; pad?: PadId; people: { login: string; percent: number }[] }
  /** In lamports. null: cancel it. */
  | { kind: "bounty"; pad?: PadId; amount: bigint | null }
  | { kind: "stats"; pad?: PadId };

// Tickers people would mistake for the real asset.
const RESERVED = new Set(
  "ETH WETH BTC WBTC CBBTC USDC USDT DAI USD EUR SOL BNB BASE CLANKER GITHUB COPILOT MICROSOFT COINBASE PONS HOOD ROBINHOOD SOLANA STONK STONKFUN BANKR BNKR PUMP PUMPFUN CLANKREPO METEORA".split(" "),
);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Code blocks and quoted replies are talk about the command, not the command. */
function spokenLines(body: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of body.replace(/<!--[\s\S]*?(-->|$)/g, "").split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (fence || /^( {4}|\t)/.test(line) || /^\s*>/.test(line)) continue;
    out.push(line.trim());
  }
  return out;
}

// What GitHub writes when someone drops a picture into a comment. Neither pattern can cross into the next image, which
// also keeps them fast on hostile text.
const IMAGES = /!\[[^\[\]]*\]\(([^()\s]*)[^()]*\)|<img\b[^<>]*>/gi;
const ASSET = /^https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

// "on pons" and the like may come first or last. Launches can't be undone, so near misses are questioned instead of becoming a name.
const PLACE = "(clankrepo|clanker|bankr|pons|stonk|pump)(?:(?<=clankrepo)(?:\\.xyz)?|(?<=clanker)(?:\\.world)?|(?<=bankr)(?:\\.bot)?|(?<=pons)(?:family)?(?:\\.com)?|(?<=stonk)(?:[ .]?fun)?(?:\\.xyz)?|(?<=pump)(?:[ .]?fun)?)";
const PLACE_FIRST = new RegExp(`^on\\s+${PLACE}\\s+`, "i");
const PLACE_LAST = new RegExp(`\\s+on\\s+${PLACE}[.!]?$`, "i");
const NEAR_MISS = [new RegExp(`^${PLACE}[.!]?$`, "i"), /\bon\s+(clankrepo|clanker|bankr|pons|stonk|pump|meteora)/i, /^(on|at|with|via) \S+$/];

const OFF = /^(off|none|stop|cancel|remove)[.!]?$/i;
export const MAX_PEOPLE = 10;

function readSplit(said: string): { people: { login: string; percent: number }[] } | string {
  if (OFF.test(said)) return { people: [] };
  const words = said.slice(0, 1_000).split(/[\s,:=]+/).filter((w) => w && !/^and$/i.test(w)), people: { login: string; percent: number }[] = [];
  const how = "Write each person's GitHub name and a whole percentage.";
  if (!words.length || words.length % 2) return how;
  for (let i = 0; i < words.length; i += 2) {
    const login = /^@([a-z0-9](?:[a-z0-9-]{0,38}))$/i.exec(words[i]!)?.[1], percent = Number(/^(\d{1,3})%[.]?$/.exec(words[i + 1]!)?.[1]);
    if (!login || !(percent >= 1 && percent <= 100)) return how;
    if (people.some((p) => p.login.toLowerCase() === login.toLowerCase())) return `You listed ${login} twice.`;
    people.push({ login, percent });
  }
  if (people.length > MAX_PEOPLE) return `You can share with up to ${MAX_PEOPLE} people.`;
  const all = people.reduce((n, p) => n + p.percent, 0);
  return all > 100 ? `Those shares add up to ${all}%. They can't go above 100%.` : { people };
}
function readBounty(said: string): { amount: bigint | null } | null {
  if (OFF.test(said)) return { amount: null };
  const m = /^(\d{1,6})(?:\.(\d{1,9}))?\s?SOL[.!]?$/i.exec(said);
  return m && { amount: BigInt(m[1]!) * 1_000_000_000n + BigInt((m[2] ?? "").padEnd(9, "0")) };
}

/** null means the comment isn't talking to the bot. */
export function parseCommand(body: string, bot: string): Command | null {
  const re = new RegExp(`^@${escapeRe(bot)}\\s+(launch|split|bounty|stats)\\b\\s*(.*)$`, "i");
  const lines = spokenLines(body);
  for (const [n, line] of lines.entries()) {
    const m = re.exec(line);
    if (!m) continue;
    const what = m[1]!.toLowerCase(), text = m[2]!;
    const pictures = [...[text, ...lines.slice(n + 1)].join("\n").matchAll(IMAGES)]
      .map((x) => x[1] ?? /\ssrc\s*=\s*["']?([^"'\s>]+)/i.exec(x[0])?.[1] ?? "");
    const image = pictures.map((u) => ASSET.exec(u)?.[1]?.toLowerCase()).find(Boolean);
    let said = text.replace(IMAGES, " ").replace(/\s+/g, " ").trim();
    const place = PLACE_FIRST.exec(what === "launch" ? said : `${said} `) ?? PLACE_LAST.exec(` ${said}`);
    const front = place && PLACE_FIRST.test(`${said} `);
    if (place) said = (front ? said.slice(place[0].trim().length) : said.slice(0, Math.max(0, place.index - 1))).trim();
    const at = place?.[1]!.toLowerCase() ?? "clanker";
    const pad = (at === "stonk" || at === "pump" ? `${at}fun` : at) as PadId;
    const only = place ? { pad } : {};
    if (what === "stats") return { kind: "stats", ...only };
    if (what === "split") {
      const got = readSplit(said);
      return typeof got === "string" ? { kind: "invalid", reason: got, example: "split @ann 20% @ben 10%" } : { kind: "split", ...only, ...got };
    }
    if (what === "bounty") {
      const got = readBounty(said);
      return got ? { kind: "bounty", ...only, ...got } : { kind: "invalid", reason: "Say how much SOL to offer.", example: "bounty 0.5 SOL" };
    }
    const [first = "", ...rest] = said.split(/\s+/);
    const symbol = first.replace(/^\$/, "").toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) {
      return { kind: "invalid", reason: "The ticker needs 2 to 10 letters or numbers." };
    }
    if (RESERVED.has(symbol)) return { kind: "invalid", reason: `The ticker ${symbol} is reserved.` };
    if (pictures.length && !image) {
      return { kind: "invalid", reason: "I can only use a picture attached to the comment itself. Drop the image into the comment box on GitHub." };
    }
    const about = readAbout(lines.slice(n + 1).map((l) => l.replace(IMAGES, " ").trim()));
    if (typeof about === "string") return { kind: "invalid", reason: about };
    const logo = { ...(image ? { image } : {}), ...(Object.keys(about).length ? { about } : {}) };
    const name = rest.join(" ").replace(/^["“]|["”]$/g, "").trim();
    if (!name) return { kind: "launch", pad, symbol, ...logo };
    if (NEAR_MISS.some((x) => x.test(name))) {
      return { kind: "invalid", reason: "I can launch on Clanker, ClankRepo's own launchpad, Bankr, Pons, StonkFun or pump.fun. Clanker is used unless you end the command with `on clankrepo`, `on bankr`, `on pons`, `on stonkfun` or `on pump`." };
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(name)) {
      return {
        kind: "invalid",
        reason: "The name can use up to 32 letters, numbers, spaces, dots, dashes and underscores.",
      };
    }
    return { kind: "launch", pad, symbol, name, ...logo };
  }
  return null;
}
