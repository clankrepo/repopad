// npm run demo: the whole product on your machine, with a pretend GitHub and a Base fork.
import { startStack } from "./stack.ts";

const s = await startStack({ port: Number(process.env.PORT ?? 8787), log: (t) => console.log("bot:", t) });
process.on("SIGINT", () => { s.stop(); process.exit(0); });
const ada = { id: 501, login: "demo-ada", type: "User" };
const lin = { id: 502, login: "demo-lin", type: "User" };
s.gh.signedIn = ada;
const launches = [
  { repo: s.gh.addRepo(lin, "tinyqueue", 71), say: "launch QUEUE" },
  { repo: s.gh.addRepo(ada, "pixel-lint", 72), say: "launch PXLINT Pixel Lint" },
  { repo: s.gh.addRepo(ada, "fastdb", 73), say: "launch FASTDB" },
];
for (const l of launches) s.gh.say(l.repo.full_name, 1, l.repo.owner, `@${s.gh.bot.login} ${l.say}`);
await s.bot.tick();
await s.skip(3600);
let n = 1;
for (const c of await s.chain.coins()) await s.trade(c.token, "0.4", n++);
console.log(`\nDemo ready: ${s.site}\nSigning in uses the pretend account "${ada.login}". Press Ctrl+C to stop.`);
