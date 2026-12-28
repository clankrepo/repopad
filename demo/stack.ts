// Everything running locally: a Base fork, the pad, a pretend GitHub, the bot and the site. Needs `anvil` and a
// compiled contracts/out (forge build).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer as createSite, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createTestClient, createWalletClient, http, parseEther, publicActions, type Abi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { Bot } from "../server/bot.ts";
import { Chain } from "../server/chain.ts";
import { Feed } from "../server/feed.ts";
import { GitHub } from "../server/github.ts";
import { Logos } from "../server/logo.ts";
import { FileStore } from "../server/store.ts";
import { handler } from "../server/web.ts";
import { FakeGitHub } from "./fake-github.ts";

const FACTORY = "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0";
const ESCROW = "0x5dd237d1f716C65426CCd2FAe82B95109825FA61";
const WETH = "0x4200000000000000000000000000000000000006";
const artifact = (path: string) => {
  const a = JSON.parse(readFileSync(new URL(`../contracts/out/${path}.json`, import.meta.url), "utf8"));
  return { abi: a.abi as Abi, bytecode: a.bytecode.object as Hex };
};
const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => done(port));
  });
});

export async function startStack(o: {
  port?: number; log?: (s: string) => void;
  /** Use the real GitHub for comments, in one repo only. Sign-in stays pretend. */
  live?: { github: GitHub; handle: string; repo: string };
} = {}) {
  const rpcPort = await freePort();
  const upstream = process.env.BASE_RPC_URL ?? "https://mainnet.base.org";
  const anvil = spawn("anvil", ["--fork-url", upstream, "--port", String(rpcPort), "--silent", "--chain-id", "8453"], { stdio: "ignore" });
  const rpc = `http://127.0.0.1:${rpcPort}`;
  const transport = http(rpc, { timeout: 60_000 });
  const pub = createPublicClient({ chain: base, transport, pollingInterval: 200 });
  const test = createTestClient({ chain: base, mode: "anvil", transport }).extend(publicActions);
  const gh = new FakeGitHub();
  let server: Server | undefined;
  const stop = () => { server?.closeAllConnections(); server?.close(); gh.close(); anvil.kill(); };
  try {
    for (let n = 0; ; n++) {
      if (anvil.exitCode !== null) throw new Error("anvil stopped");
      if (await pub.getBlockNumber().then(() => true, () => false)) break;
      if (n > 60) throw new Error("anvil didn't start");
      await new Promise((r) => setTimeout(r, 500));
    }
    // fresh keys: anvil's well-known accounts carry delegated code on Base
    const actor = async () => {
      const key = generatePrivateKey();
      const account = privateKeyToAccount(key);
      await test.setBalance({ address: account.address, value: parseEther("100") });
      return { key, account, wallet: createWalletClient({ chain: base, transport, account }) };
    };
    const [owner, botWallet, trader] = [await actor(), await actor(), await actor()];
    const treasury = privateKeyToAccount(generatePrivateKey()).address;
    const deploy = async (path: string, args: unknown[]): Promise<Address> => {
      const hash = await owner.wallet.deployContract({ ...artifact(path), args });
      return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
    };
    const pad = await deploy("ClankRepoPad.sol/ClankRepoPad", [owner.account.address, botWallet.account.address, FACTORY, ESCROW, WETH, treasury, 25]);

    await gh.listen();
    const port = o.port ?? (await freePort());
    const site = `http://localhost:${port}`;
    const store = new FileStore(join(mkdtempSync(join(tmpdir(), "clank-repo-")), "bot.json"));
    const chain = new Chain(rpc, pad, botWallet.key, store);
    const github = o.live?.github ?? new GitHub(gh.url, "bot-token");
    const logos = new Logos(store, o.live ? {} : { web: gh.url });
    const feed = new Feed(chain, github, store, logos);
    const bot = new Bot(github, chain, store, logos, {
      handle: o.live?.handle ?? gh.bot.login, testRepo: o.live?.repo, site, log: o.log,
    });
    server = createSite(handler(chain, feed, store, logos, {
      site, handle: o.live?.handle ?? gh.bot.login, secret: generatePrivateKey(),
      avatars: o.live ? "https://avatars.githubusercontent.com" : gh.url, explorer: "https://basescan.org",
      oauth: { clientId: "demo", clientSecret: "demo-secret", web: gh.url, api: gh.url },
    }));
    await new Promise<void>((done, fail) => server!.once("error", fail).listen(port, done));

    /** Real swaps through the coin's live Clanker v5 pool, past the anti-snipe window. */
    let swapper: Address | undefined;
    const trade = async (token: Address, ethEach: string, times: number) => {
      const read = (functionName: string) => pub.readContract({
        address: FACTORY, functionName, abi: artifact("IClankerV5.sol/IClankerV5FactoryPool").abi,
      });
      const [hooks, tickSpacing, pm] = await Promise.all([read("hook"), read("tickSpacing"), read("poolManager")]);
      swapper ??= await deploy("ClankRepoFork.t.sol/Swapper", [pm]);
      const key = { currency0: `0x${"0".repeat(40)}`, currency1: token, fee: 0, tickSpacing, hooks };
      for (let n = 0; n < times; n++) {
        const hash = await trader.wallet.writeContract({
          address: swapper, abi: artifact("ClankRepoFork.t.sol/Swapper").abi, functionName: "buy",
          args: [key, trader.account.address], value: parseEther(ethEach),
        });
        const r = await pub.waitForTransactionReceipt({ hash });
        if (r.status !== "success") throw new Error("buy failed");
      }
    };
    const skip = async (seconds: number) => {
      await test.increaseTime({ seconds });
      await test.mine({ blocks: 1 });
    };
    return { gh, chain, bot, feed, site, pad, pub, rpc, botKey: botWallet.key, trade, skip, stop };
  } catch (e) {
    stop();
    throw e;
  }
}
