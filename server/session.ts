import { createHmac, timingSafeEqual } from "node:crypto";

/** Small signed cookie values: base64url(json).hmac */
export type Purpose = "login" | "session";
export function seal(secret: string, purpose: Purpose, value: object, ttlMs: number): string {
  const body = Buffer.from(JSON.stringify({ ...value, exp: Date.now() + ttlMs })).toString("base64url");
  return `${body}.${mac(secret, purpose, body)}`;
}
export function open<T>(secret: string, purpose: Purpose, sealed: string | undefined): T | null {
  const [body, sig, extra] = (sealed ?? "").split(".");
  if (!body || !sig || extra !== undefined) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(secret, purpose, body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const v = JSON.parse(Buffer.from(body, "base64url").toString());
  return v.exp > Date.now() ? (v as T) : null;
}
const mac = (secret: string, purpose: Purpose, body: string) =>
  createHmac("sha256", secret).update(`${purpose}.${body}`).digest("base64url");
