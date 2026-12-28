// A coin's logo: the picture attached to the launch comment. The bytes are copied before launch, so deleting or
// changing the attachment later doesn't change the coin. The file's real type is read from its bytes.
import type { Store } from "./store.ts";

export const MAX_BYTES = 2_000_000;
const MAX_SIDE = 4096; // a tiny file can unpack into a picture big enough to freeze a browser

/** A problem the person who commented can fix. The message is shown to them. */
export class BadLogo extends Error {}
export type Picture = { type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; width: number; height: number };

export function identify(b: Buffer): Picture | null {
  if (b.length < 32) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.toString("latin1", 12, 16) === "IHDR") {
    return { type: "image/png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return { type: "image/gif", width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const type = "image/webp";
    switch (b.toString("latin1", 12, 16)) {
      case "VP8X": return { type, width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
      case "VP8L": { const n = b.readUInt32LE(21); return { type, width: (n & 0x3fff) + 1, height: ((n >>> 14) & 0x3fff) + 1 }; }
      case "VP8 ": return { type, width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
      const m = b[i + 1]!;
      if (m === 0xff) { i++; continue; }
      // the frame header holds the size; C4, C8 and CC share its range but are something else
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
        return { type: "image/jpeg", width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

export class Logos {
  private store: Store;
  private web: string;
  private hidden: Set<string>;
  /** `hidden`: repo ids whose logo must not be shown. */
  constructor(store: Store, o: { web?: string; hidden?: string } = {}) {
    this.store = store;
    this.web = o.web ?? "https://github.com";
    this.hidden = new Set((o.hidden ?? "").split(/[\s,]+/).filter(Boolean));
  }

  private async index(): Promise<Record<string, string>> { return JSON.parse((await this.store.read("logos")) ?? "{}"); }
  /** Which repos have a logo to show. */
  async ids(): Promise<Set<string>> {
    return new Set(Object.keys(await this.index()).filter((id) => !this.hidden.has(id)));
  }

  private async download(asset: string): Promise<Buffer> {
    const r = await fetch(`${this.web}/user-attachments/assets/${asset}`, { signal: AbortSignal.timeout(20_000) });
    const at = new URL(r.url);
    const github = at.origin === new URL(this.web).origin || at.hostname.endsWith(".githubusercontent.com") ||
      /^github-production-user-asset-[a-z0-9]+\.s3\.amazonaws\.com$/.test(at.hostname);
    if (!github) throw new Error("the attachment left GitHub");
    if (r.status === 404) throw new BadLogo("I couldn't open that picture. Please attach it to a new comment and try again.");
    if (!r.ok || !r.body) throw new Error(`the attachment answered ${r.status}`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const p of r.body) {
      parts.push(p);
      if ((size += p.length) > MAX_BYTES) throw new BadLogo("That picture is too big. Please post a new comment with one under 2 MB.");
    }
    return Buffer.concat(parts);
  }

  /** Called just before a launch. Without an attachment it clears what an earlier failed launch may have left. */
  async set(repoId: number, asset: string | undefined) {
    const all = await this.index();
    if (!asset) {
      if (!(repoId in all)) return;
      delete all[repoId];
      return this.store.write("logos", JSON.stringify(all));
    }
    const bytes = await this.download(asset);
    const pic = identify(bytes);
    if (!pic) throw new BadLogo("I can't use that file as a logo. Please post a new comment with a PNG, JPG, GIF or WebP picture.");
    if (!pic.width || !pic.height || pic.width > MAX_SIDE || pic.height > MAX_SIDE) {
      throw new BadLogo(`That picture is too large. Please post a new comment with one up to ${MAX_SIDE} pixels wide and high.`);
    }
    await this.store.write(`logo:${repoId}`, bytes.toString("base64"));
    await this.store.write("logos", JSON.stringify({ ...all, [repoId]: pic.type }));
  }

  async get(repoId: string): Promise<{ type: string; bytes: Buffer } | null> {
    if (this.hidden.has(repoId)) return null;
    const type = (await this.index())[repoId];
    const data = type && (await this.store.read(`logo:${repoId}`));
    return type && data ? { type, bytes: Buffer.from(data, "base64") } : null;
  }
}
