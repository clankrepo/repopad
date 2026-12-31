// The picture a repo shows in its README. GitHub serves it through its own proxy, so it can't load fonts or run anything.
import type { FeedItem } from "./feed.ts";
import { PADS } from "./pads.ts";

// Verdana's widths at 11px, in tenths of a pixel. `textLength` makes other fonts take the same room.
const WIDE: Record<string, number> = { " ": 39, ".": 40, ",": 40, "$": 70, "<": 90, I: 46, J: 50, M: 93, W: 109, Q: 87, O: 87, G: 85, H: 83, N: 82, D: 85, i: 30, l: 30, t: 43, f: 39, r: 47, m: 107, w: 90, s: 57 };
const width = (s: string) => [...s].reduce((n, c) => n + (WIDE[c] ?? (/[A-Z]/.test(c) ? 75 : 69)), 0) / 10;
const safe = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const amount = (n: number, coin: string) => (n === 0 ? `0 ${coin}` : n < 0.001 ? `<0.001 ${coin}` : `${n.toLocaleString("en", { maximumFractionDigits: n < 1 ? 3 : 2 })} ${coin}`);

/** `earned` is in the coin's smallest unit. */
export function drawBadge(c: FeedItem, earned: string): string {
  const { coin, decimals } = PADS[c.pad];
  const value = c.market?.usd != null ? `$${short.format(c.market.usd)}` : c.cap ? amount(c.cap, coin) : null;
  const parts = [`$${c.symbol}`, ...(value ? [value] : []), `${amount(Number(earned) / 10 ** decimals, coin)} earned`];
  const fills = ["#131318", "#2d2d38", "#69d79a"], ink = ["#f4f2f7", "#f4f2f7", "#131318"];
  let x = 0;
  const cells = parts.map((text, i) => {
    const w = Math.round(width(text)), icon = i === 0 ? 20 : 0, last = i === parts.length - 1, at = x, all = w + 16 + icon;
    x += all;
    return `<rect x="${at}" width="${all}" height="24" fill="${fills[last ? 2 : i]}"/>` +
      (icon ? `<path d="M8 17V13h3v4zM12.500 17V9h3v8zM17 17V6h3v11z" fill="#69d79a"/>` : "") +
      `<text x="${at + 8 + icon}" y="16" textLength="${w}" fill="${ink[last ? 2 : i]}">${safe(text)}</text>`;
  });
  const label = safe(parts.join(", "));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${x}" height="24" role="img" aria-label="${label}"><title>${label}</title>` +
    `<clipPath id="r"><rect width="${x}" height="24" rx="6"/></clipPath><g clip-path="url(#r)" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11">${cells.join("")}</g></svg>`;
}
