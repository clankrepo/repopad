// Made-up coins for the preview build only. The page labels every one of them as an example.
import type { FeedItem } from "./feed.ts";

const rows: [string, string, string, string, number, number, number, number, string][] = [
  // ticker, repo, description, language, stars, cap $, 24h %, 24h volume $, shape of the year
  ["FASTDB", "fastdb", "An embedded key-value store that fits in one file", "Rust", 8421, 412000, 18.4, 96400, "rise"],
  ["PXLINT", "pixel-lint", "Finds misaligned pixels in your screenshots", "TypeScript", 1290, 88400, -6.2, 14100, "steady"],
  ["QUEUE", "tinyqueue", "A job queue with no server to run", "Go", 3075, 156000, 3.1, 28800, "waves"],
  ["GLYPH", "glyphsmith", "Draw a font in the browser", "JavaScript", 640, 31200, 41.7, 22900, "burst"],
  ["ORBIT", "orbit-sim", "N-body gravity you can play with", "C++", 2210, 67500, -12.8, 9300, "fade"],
  ["SPROUT", "sprout", "Turns plain notes into a small website", "Python", 5130, 203000, 7.9, 41200, "waves"],
  ["MOTH", "mothlight", "A quiet colour theme for every editor", "Lua", 412, 18900, 0.4, 1200, "steady"],
  ["TIDE", "tidewater", "Tide tables for people who fish", "Swift", 178, 9700, -2.3, 640, "burst"],
];
function year(shape: string, seed: number): number[] {
  let s = seed * 7919;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  return Array.from({ length: 52 }, (_, i) => {
    const x = i / 51;
    const base = shape === "rise" ? 4 + 46 * x ** 1.6
      : shape === "fade" ? 40 * (1 - x) ** 1.3 + 3
      : shape === "waves" ? 16 + 15 * Math.sin(x * 15 + seed)
      : shape === "burst" ? 3 + 52 * Math.exp(-(((x - 0.25 - (seed % 5) / 9) * 9) ** 2))
      : 11;
    return Math.max(0, Math.round(base * (0.45 + rnd() * 1.1)));
  });
}
export function samples(now = Date.now()): FeedItem[] {
  return rows.map(([symbol, repo, description, language, stars, usd, change24h, volume24h, shape], i) => ({
    pad: (["clanker", "bankr", "pons", "stonkfun", "pumpfun", "clankrepo"] as const)[i % 6]!, repoId: String(i + 1), accountId: String(i + 1), repo: `example/${repo}`, name: repo, symbol, fees: "0", cap: 0,
    token: "0x0000000000000000000000000000000000000000", launchedAt: Math.floor(now / 1000) - (i * i * 9 + i * 5 + 1) * 3600,
    facts: { at: now, fullName: `example/${repo}`, description, language, stars, pushedAt: new Date(now - (i + 1) * 5_400_000).toISOString(), weeks: year(shape, i + 3) },
    market: { usd, change24h, volume24h }, logo: false,
  }));
}
