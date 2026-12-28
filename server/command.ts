// Reads "@bot launch TICKER [Optional name]" out of a GitHub comment.

export type Command = { kind: "launch"; symbol: string; name?: string } | { kind: "invalid"; reason: string };

// Tickers people would mistake for the real asset.
const RESERVED = new Set(
  "ETH WETH BTC WBTC CBBTC USDC USDT DAI USD EUR SOL BNB BASE CLANKER GITHUB COPILOT MICROSOFT COINBASE".split(" "),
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

/** null means the comment isn't talking to the bot. */
export function parseCommand(body: string, bot: string): Command | null {
  const re = new RegExp(`^@${escapeRe(bot)}\\s+launch\\b\\s*(.*)$`, "i");
  for (const line of spokenLines(body)) {
    const m = re.exec(line);
    if (!m) continue;
    const [first = "", ...rest] = m[1]!.trim().split(/\s+/);
    const symbol = first.replace(/^\$/, "").toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) {
      return { kind: "invalid", reason: "The ticker needs 2 to 10 letters or numbers." };
    }
    if (RESERVED.has(symbol)) return { kind: "invalid", reason: `The ticker ${symbol} is reserved.` };
    const name = rest.join(" ").replace(/^["“]|["”]$/g, "").trim();
    if (!name) return { kind: "launch", symbol };
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(name)) {
      return {
        kind: "invalid",
        reason: "The name can use up to 32 letters, numbers, spaces, dots, dashes and underscores.",
      };
    }
    return { kind: "launch", symbol, name };
  }
  return null;
}
