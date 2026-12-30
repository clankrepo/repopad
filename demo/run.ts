// npm run demo: the whole product on your machine, with a pretend GitHub and forks of Base and Robinhood Chain.
import { startStack } from "./stack.ts";

const s = await startStack({ port: Number(process.env.PORT ?? 8787), log: (t) => console.log("bot:", t) });
process.on("SIGINT", () => { s.stop(); process.exit(0); });
const ada = { id: 501, login: "demo-ada", type: "User" };
const lin = { id: 502, login: "demo-lin", type: "User" };
s.gh.signedIn = ada;
const launches = [
  { repo: s.gh.addRepo(lin, "tinyqueue", 71), say: "launch QUEUE" },
  { repo: s.gh.addRepo(ada, "pixel-lint", 72), say: "launch PXLINT Pixel Lint on pons" },
  { repo: s.gh.addRepo(ada, "fastdb", 73), say: "launch FASTDB" },
];
const facts: [string, string, number][] = [["Go", "A job queue with no server to run", 3], ["TypeScript", "Finds misaligned pixels in your screenshots", 8], ["Rust", "An embedded key-value store that fits in one file", 5]];
launches.forEach((l, n) => {
  const [language, description, k] = facts[n]!;
  Object.assign(l.repo, { language, description, stargazers_count: 310 * k, pushed_at: new Date(Date.now() - k * 3_600_000).toISOString() });
  s.gh.weeks.set(l.repo.full_name, Array.from({ length: 52 }, (_, i) => Math.round(12 + 11 * Math.sin(i / k) + ((i * 37 * k) % 9))));
});
for (const l of launches) s.gh.say(l.repo.full_name, 1, l.repo.owner, `@${s.gh.bot.login} ${l.say}`);
await s.bot.tick();
await s.skip(3600);
let n = 1;
for (const c of await s.chain.coins()) await s.trade(c, "0.4", n++);
for (const c of await s.chain.coins()) if (c.pad === "pons") await s.sweep(c.token as `0x${string}`);
await s.feed.refresh();
console.log(`\nDemo ready: ${s.site}\nSigning in uses the pretend account "${ada.login}". Press Ctrl+C to stop.`);
