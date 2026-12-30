// npm start: the bot and the site as one long-running server.
import { createServer } from "node:http";
import { setup } from "./setup.ts";

const app = setup(process.env, false);
const port = Number(process.env.PORT ?? 8787);
createServer(app.handle).listen(port, process.env.HOST ?? "127.0.0.1", () => console.log(`site: ${process.env.SITE_URL} (port ${port})`));

const every = Number(process.env.POLL_MS ?? 20_000);
for (;;) {
  await app.bot.tick().catch((e) => console.error("bot:", app.brief(e)));
  await app.feed.refresh().catch((e) => console.error("feed:", app.brief(e)));
  await app.settle().catch((e) => console.error("settle:", app.brief(e)));
  await new Promise((r) => setTimeout(r, every));
}
