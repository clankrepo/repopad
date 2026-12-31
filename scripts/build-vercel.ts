// npm run build:vercel: writes .vercel/output (Vercel's Build Output API), for `vercel deploy --prebuilt`.
// Only the bundle and the static files are uploaded, never the source or .env.
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { FILES, headers } from "../server/web.ts";
import { MAX_SECONDS } from "../server/vercel.ts";

const preview = process.env.PREVIEW === "1";
const root = new URL("../", import.meta.url);
const out = new URL(".vercel/output/", root);
rmSync(out, { recursive: true, force: true });
const fn = new URL("functions/app.func/", out);
mkdirSync(fn, { recursive: true });
mkdirSync(new URL("static/", out), { recursive: true });

await build({
  entryPoints: [new URL("server/vercel.ts", root).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  outfile: new URL("index.mjs", fn).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
  bundle: true, platform: "node", target: "node22", format: "esm", minify: false, legalComments: "none",
  define: { "process.env.PREVIEW": JSON.stringify(preview ? "1" : "") },
  // older packages expect these three
  banner: { js: 'import { createRequire } from "node:module"; import { fileURLToPath as pathOf_ } from "node:url"; ' +
    'const require = createRequire(import.meta.url), __filename = pathOf_(import.meta.url), __dirname = pathOf_(new URL(".", import.meta.url));' },
});
writeFileSync(new URL(".vc-config.json", fn), JSON.stringify({
  runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: MAX_SECONDS,
}));
for (const [path, [file]] of Object.entries(FILES)) {
  cpSync(new URL(file, root), new URL(`static${path === "/" ? "/index.html" : path}`, out));
}
writeFileSync(new URL("config.json", out), JSON.stringify({
  version: 3,
  routes: [
    { src: "/(.*)", headers: { ...headers("https://avatars.githubusercontent.com", true), ...(preview ? { "x-robots-tag": "noindex" } : {}) }, continue: true },
    { src: "/(.*)\\.woff2", headers: { "cache-control": "public, max-age=604800" }, continue: true },
    // the site's first address. Pages and sign-in move on; coins launched before still get their name, picture and badge from it
    ...(preview ? [] : ["www.clankrepo.xyz", "clankrepo.xyz"].map((value) => ({ src: "/(|auth/.*)", has: [{ type: "host", value }], status: 307, headers: { location: "https://www.repopad.dev/$1" } }))),
    { handle: "filesystem" },
    { src: "/(api|auth|meta|logo|badge)/(.*)", dest: "/app" },
  ],
  crons: preview ? [] : [{ path: "/api/cron", schedule: "* * * * *" }],
}, null, 2));
console.log(preview ? "Built a PREVIEW in .vercel/output" : "Built .vercel/output");
