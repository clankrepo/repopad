// The same app as one Vercel function. Vercel calls /api/cron every minute with CRON_SECRET.
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { brief } from "./log.ts";
import { PADS } from "./pads.ts";
import { samples } from "./sample.ts";
import { setup } from "./setup.ts";

export const MAX_SECONDS = 300;
let app: ReturnType<typeof setup> | undefined;
const sha = (s: string) => createHash("sha256").update(s).digest();

export default async function (req: IncomingMessage, res: ServerResponse) {
  const json = (status: number, v: object) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(v));
  };
  // `PREVIEW=1 npm run build:vercel` bakes this in: the design with nothing behind it, and no settings needed
  if (process.env.PREVIEW === "1") {
    const path = req.url?.split("?")[0];
    if (path === "/api/config") {
      return json(200, { handle: "ClankRepo", avatars: "https://avatars.githubusercontent.com", pads: PADS, preview: true });
    }
    if (path === "/api/coins") return json(200, samples());
    return json(404, { error: "Launches aren't open yet." });
  }
  try {
    app ??= setup(process.env, true);
    if (req.url?.split("?")[0] !== "/api/cron") return await app.handle(req, res);
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret || secret.length < 32 || !timingSafeEqual(sha(req.headers.authorization ?? ""), sha(`Bearer ${secret}`))) {
      return json(401, { error: "Not allowed." });
    }
    // leave time to finish a launch that has already started
    const deadline = Date.now() + (MAX_SECONDS - 150) * 1000;
    const ran = await app.bot.tick(deadline);
    // a feed problem must not look like a bot problem
    if (ran) await app.feed.refresh(deadline).catch((e) => console.error("feed:", brief(e)));
    if (ran) await app.settle().catch((e) => console.error("settle:", brief(e)));
    json(200, { ran });
  } catch (e) {
    console.error(brief(e));
    if (!res.headersSent) json(500, { error: "Something went wrong. Please try again." });
  }
}
