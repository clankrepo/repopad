// What an owner may add under the launch command: a description and links. They are written by strangers and can't be
// checked, so each is held to one strict shape.
import type { PadId } from "./pads.ts";
import type { Store } from "./store.ts";

export type About = { description?: string; website?: string; x?: string; telegram?: string };
const MAX_TEXT = 200;
const FIELD = /^(?:[-*+]\s+)?(?:\*\*|__)?(description|desc|website|site|x|twitter|telegram|tg)(?:\*\*|__)?\s?:(?:\*\*|__)?\s*(.*)$/i;
const SAME: Record<string, keyof About> = { desc: "description", site: "website", twitter: "x", tg: "telegram" };

function website(v: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    const ok = u.protocol === "https:" && !u.username && !u.password && !u.port && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(u.hostname) && u.href.length <= MAX_TEXT;
    return ok ? u.href : null;
  } catch { return null; }
}
const on = (v: string, hosts: string) => new RegExp(`^(?:https?://)?(?:www\\.)?(?:${hosts})/`, "i").test(v) ? v.replace(/^(?:https?:\/\/)?[^/]+\//i, "").replace(/[/?#]+$|[?#].*$/, "").replace(/\/$/, "") : v.replace(/^@/, "");
function x(v: string): string | null {
  const at = on(v, "x\\.com|twitter\\.com");
  return /^(?:[A-Za-z0-9_]{1,15}|i\/communities\/\d{1,25})$/.test(at) ? `https://x.com/${at}` : null;
}
function telegram(v: string): string | null {
  const at = on(v, "t\\.me|telegram\\.me");
  return /^(?:[A-Za-z][A-Za-z0-9_]{3,31}|\+[A-Za-z0-9_-]{8,40})$/.test(at) ? `https://t.me/${at}` : null;
}

/** Reads the lines under the command. A string is what's wrong with them: launches can't be undone, so nothing is guessed. */
export function readAbout(lines: string[]): About | string {
  const out: About = {};
  for (const line of lines) {
    const m = FIELD.exec(line);
    if (!m) continue;
    const word = m[1]!.toLowerCase(), key = SAME[word] ?? (word as keyof About);
    const value = m[2]!.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
    if (!value || out[key]) continue;
    if (key === "description") {
      if (value.length > MAX_TEXT) return `The description can have up to ${MAX_TEXT} characters. Yours has ${value.length}.`;
      out.description = value;
      continue;
    }
    const link = value.length <= MAX_TEXT + 2 ? { website, x, telegram }[key](value.replace(/^<(.*)>$/, "$1")) : null;
    if (!link) {
      return { website: "The website needs to be an https address, like `website: https://example.com`.", x: "The X link needs to be an account, like `x: @name`.",
        telegram: "The Telegram link needs to be a public name or an invite link, like `telegram: @name`." }[key];
    }
    out[key] = link;
  }
  return out;
}

/** Kept by "launchpad:repo id", because a repo can have a coin on more than one. Older coins are kept by repo id alone.
 *  Written by the bot only, one run at a time. */
export const savedAbout = async (store: Store): Promise<Record<string, About>> => JSON.parse((await store.read("about")) ?? "{}");
export const aboutOf = (all: Record<string, About>, pad: PadId, repoId: string) => all[`${pad}:${repoId}`] ?? all[repoId];
export async function saveAbout(store: Store, pad: PadId, repoId: number, about: About) {
  const all = await savedAbout(store);
  all[`${pad}:${repoId}`] = about; // even when empty: it clears what a failed attempt left, and marks a coin with its own details page
  await store.write("about", JSON.stringify(all));
}
