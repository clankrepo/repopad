// Reads "@bot launch TICKER [Optional name]", and a picture attached after it, out of a GitHub comment.

export type Command = { kind: "launch"; symbol: string; name?: string; image?: string } | { kind: "invalid"; reason: string };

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

// What GitHub writes when someone drops a picture into a comment. Neither pattern can cross into the next image, which
// also keeps them fast on hostile text.
const IMAGES = /!\[[^\[\]]*\]\(([^()\s]*)[^()]*\)|<img\b[^<>]*>/gi;
const ASSET = /^https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/** null means the comment isn't talking to the bot. */
export function parseCommand(body: string, bot: string): Command | null {
  const re = new RegExp(`^@${escapeRe(bot)}\\s+launch\\b\\s*(.*)$`, "i");
  const lines = spokenLines(body);
  for (const [n, line] of lines.entries()) {
    const m = re.exec(line);
    if (!m) continue;
    const pictures = [...[m[1]!, ...lines.slice(n + 1)].join("\n").matchAll(IMAGES)]
      .map((x) => x[1] ?? /\ssrc\s*=\s*["']?([^"'\s>]+)/i.exec(x[0])?.[1] ?? "");
    const image = pictures.map((u) => ASSET.exec(u)?.[1]?.toLowerCase()).find(Boolean);
    const [first = "", ...rest] = m[1]!.replace(IMAGES, " ").trim().split(/\s+/);
    const symbol = first.replace(/^\$/, "").toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) {
      return { kind: "invalid", reason: "The ticker needs 2 to 10 letters or numbers." };
    }
    if (RESERVED.has(symbol)) return { kind: "invalid", reason: `The ticker ${symbol} is reserved.` };
    if (pictures.length && !image) {
      return { kind: "invalid", reason: "I can only use a picture attached to the comment itself. Drop the image into the comment box on GitHub." };
    }
    const logo = image ? { image } : {};
    const name = rest.join(" ").replace(/^["“]|["”]$/g, "").trim();
    if (!name) return { kind: "launch", symbol, ...logo };
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(name)) {
      return {
        kind: "invalid",
        reason: "The name can use up to 32 letters, numbers, spaces, dots, dashes and underscores.",
      };
    }
    return { kind: "launch", symbol, name, ...logo };
  }
  return null;
}
