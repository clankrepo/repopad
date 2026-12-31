// Everything running locally: forks of Base and Robinhood Chain, all their pads, a pretend GitHub, the bot and the site. Needs `anvil` and a
// compiled contracts/out (forge build).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer as createSite, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createTestClient, createWalletClient, encodeAbiParameters, http, keccak256, parseEther, publicActions, type Abi, type Address, type Chain, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base, robinhood } from "viem/chains";
import { Bot } from "../server/bot.ts";
import { bankrFactoryAbi, ponsFactoryAbi } from "../server/abi.ts";
import { BankrChain, ClankerChain, PonsChain, type Coin } from "../server/chain.ts";
import { Feed } from "../server/feed.ts";
import { GitHub } from "../server/github.ts";
import { Launchpads } from "../server/launchpads.ts";
import { Logos } from "../server/logo.ts";
import { FileStore } from "../server/store.ts";
import { Prices } from "../server/prices.ts";
import { handler } from "../server/web.ts";
import { setupBankr } from "../scripts/bankr-setup.ts";
import { FakeGitHub } from "./fake-github.ts";

const FACTORY = "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0";
const ESCROW = "0x5dd237d1f716C65426CCd2FAe82B95109825FA61";
const WETH = "0x4200000000000000000000000000000000000006";
const BANKR_FACTORY = "0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E";
const PONS_FACTORY = "0x134216dE473810945cD63d6c874e7a5c42E64ced";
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

type Actor = { key: Hex; account: ReturnType<typeof privateKeyToAccount> };
/** One local fork. `actors` get 100 ETH on it. */
async function fork(chain: Chain, upstream: string, actors: Actor[]) {
  const port = await freePort();
  const anvil = spawn("anvil", ["--fork-url", upstream, "--port", String(port), "--silent", "--chain-id", String(chain.id)], { stdio: "ignore" });
  const rpc = `http://127.0.0.1:${port}`;
  const transport = http(rpc, { timeout: 60_000 });
  const pub = createPublicClient({ chain, transport, pollingInterval: 200 });
  const test = createTestClient({ chain, mode: "anvil", transport }).extend(publicActions);
  const wallet = (a: Actor) => createWalletClient({ chain, transport, account: a.account });
  try {
    for (let n = 0; ; n++) {
      if (anvil.exitCode !== null) throw new Error("anvil stopped");
      if (await pub.getBlockNumber().then(() => true, () => false)) break;
      if (n > 60) throw new Error("anvil didn't start");
      await new Promise((r) => setTimeout(r, 500));
    }
    await Promise.all(actors.map((a) => test.setBalance({ address: a.account.address, value: parseEther("100") })));
  } catch (e) {
    anvil.kill();
    throw e;
  }
  const deploy = async (from: Actor, path: string, args: unknown[]): Promise<Address> => {
    const hash = await wallet(from).deployContract({ ...artifact(path), args });
    return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
  };
  let swapper: Address | undefined;
  /** Real swaps through a coin's live pool. Trade after the anti-snipe window. */
  const buy = async (trader: Actor, key: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }, manager: Address, ethEach: string, times: number) => {
    swapper ??= await deploy(trader, "ClankRepoFork.t.sol/Swapper", [manager]);
    for (let n = 0; n < times; n++) {
      const hash = await wallet(trader).writeContract({
        address: swapper, abi: artifact("ClankRepoFork.t.sol/Swapper").abi, functionName: "buy",
        args: [key, trader.account.address], value: parseEther(ethEach),
      });
      if ((await pub.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("buy failed");
    }
  };
  const skip = async (seconds: number) => {
    await test.increaseTime({ seconds });
    await test.mine({ blocks: 1 });
  };
  return { rpc, pub, test, deploy, buy, skip, stop: () => anvil.kill() };
}

export async function startStack(o: {
  port?: number; log?: (s: string) => void;
  /** Use the real GitHub for comments, in one repo only. Sign-in stays pretend. */
  live?: { github: GitHub; handle: string; repo: string };
} = {}) {
  const gh = new FakeGitHub();
  let server: Server | undefined;
  // fresh keys: anvil's well-known accounts carry delegated code on Base
  const actor = (): Actor => { const key = generatePrivateKey(); return { key, account: privateKeyToAccount(key) }; };
  const actors = [actor(), actor(), actor()] as const;
  const [owner, botWallet, trader] = actors;
  const forks = await Promise.allSettled([
    fork(base, process.env.BASE_RPC_URL ?? "https://mainnet.base.org", [...actors]),
    fork(robinhood, process.env.PONS_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com", [...actors]),
  ]);
  const stop = () => {
    server?.closeAllConnections(); server?.close(); gh.close();
    for (const f of forks) if (f.status === "fulfilled") f.value.stop();
  };
  try {
    const [B, P] = forks.map((f) => { if (f.status === "rejected") throw f.reason; return f.value; }) as [Awaited<ReturnType<typeof fork>>, Awaited<ReturnType<typeof fork>>];
    const treasury = privateKeyToAccount(generatePrivateKey()).address;
    const [pad, ponsPad] = await Promise.all([
      B.deploy(owner, "ClankRepoPad.sol/ClankRepoPad", [owner.account.address, botWallet.account.address, FACTORY, ESCROW, WETH, treasury, 25]),
      P.deploy(owner, "PonsRepoPad.sol/PonsRepoPad", [owner.account.address, botWallet.account.address, PONS_FACTORY, treasury, 25]),
    ]);

    // after the Clanker pad, because one wallet can't send two things at once
    const bankrPad = await B.deploy(owner, "BankrRepoPad.sol/BankrRepoPad", [owner.account.address, botWallet.account.address, BANKR_FACTORY, 25, 0]);
    const launchpadId = await setupBankr({ key: owner.key, treasury, bot: botWallet.account.address, rpc: B.rpc, fork: true });

    await gh.listen();
    const port = o.port ?? (await freePort());
    const site = `http://localhost:${port}`;
    const store = new FileStore(join(mkdtempSync(join(tmpdir(), "clank-repo-")), "bot.json"));
    const chain = new Launchpads<ClankerChain | BankrChain | PonsChain>([new ClankerChain(B.rpc, pad, botWallet.key, store), new BankrChain(B.rpc, bankrPad, launchpadId, botWallet.key, store, true), new PonsChain(P.rpc, ponsPad, botWallet.key, store)]);
    const github = o.live?.github ?? new GitHub(gh.url, "bot-token");
    const logos = new Logos(store, o.live ? {} : { web: gh.url });
    const feed = new Feed(chain, github, store, logos);
    const avatars = o.live ? "https://avatars.githubusercontent.com" : gh.url;
    const bot = new Bot(github, chain, store, logos, {
      handle: o.live?.handle ?? gh.bot.login, testRepo: o.live?.repo, site, avatars, log: o.log, coins: () => feed.list(),
    });
    server = createSite(handler(chain, feed, store, logos, new Prices(store), {
      site, handle: o.live?.handle ?? gh.bot.login, secret: generatePrivateKey(), avatars,
      oauth: { clientId: "demo", clientSecret: "demo-secret", web: gh.url, api: gh.url },
    }));
    await new Promise<void>((done, fail) => server!.once("error", fail).listen(port, done));

    const ZERO: Address = `0x${"0".repeat(40)}`;
    const ponsKey = async (token: Address) => {
      const at = { address: PONS_FACTORY, abi: ponsFactoryAbi } as const;
      const [l, hooks] = await Promise.all([
        P.pub.readContract({ ...at, functionName: "getLaunchedToken", args: [token] }), P.pub.readContract({ ...at, functionName: "hookOf", args: [token] }),
      ]);
      return { currency0: ZERO, currency1: token, fee: l.poolFee, tickSpacing: l.tickSpacing, hooks };
    };
    let wethSwapper: Address | undefined;
    const trade = async (c: Pick<Coin, "pad" | "token">, ethEach: string, times: number) => {
      if (c.pad === "bankr") {
        const at = { address: BANKR_FACTORY, abi: bankrFactoryAbi } as const;
        const [manager, [, key]] = await Promise.all([
          B.pub.readContract({ ...at, functionName: "poolManager" }), B.pub.readContract({ ...at, functionName: "poolOf", args: [c.token as Address] }),
        ]);
        wethSwapper ??= await B.deploy(trader, "WethSwapper.sol/WethSwapper", [manager, WETH]);
        const wallet = createWalletClient({ chain: base, transport: http(B.rpc), account: trader.account });
        for (let n = 0; n < times; n++) {
          // a fresh wallet each time, because none may hold more than 2% on the first day
          const hash = await wallet.writeContract({ address: wethSwapper, abi: artifact("WethSwapper.sol/WethSwapper").abi, functionName: "buy", args: [key, actor().account.address], value: parseEther(ethEach) });
          if ((await B.pub.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("buy failed");
        }
        return;
      }
      if (c.pad === "pons") {
        const manager = await P.pub.readContract({ address: PONS_FACTORY, abi: ponsFactoryAbi, functionName: "poolManager" });
        return P.buy(trader, await ponsKey(c.token as Address), manager, ethEach, times);
      }
      const read = (functionName: string) => B.pub.readContract({
        address: FACTORY, functionName, abi: artifact("IClankerV5.sol/IClankerV5FactoryPool").abi,
      }) as Promise<any>;
      const [hooks, tickSpacing, manager] = await Promise.all([read("hook"), read("tickSpacing"), read("poolManager")]);
      await B.buy(trader, { currency0: ZERO, currency1: c.token as Address, fee: 0, tickSpacing, hooks }, manager, ethEach, times);
    };
    /** Does what Pons' operator does on its own schedule: credits a coin's fees to its vault. */
    const sweep = async (token: Address) => {
      const k = await ponsKey(token);
      const abi = artifact("PonsRepoFork.t.sol/IPonsHook").abi;
      const account = (await P.pub.readContract({ address: k.hooks, abi, functionName: "feeSweepOperator" })) as Address;
      await P.test.impersonateAccount({ address: account });
      await P.test.setBalance({ address: account, value: parseEther("1") });
      const id = keccak256(encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
        [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
      ));
      const wallet = createWalletClient({ chain: robinhood, transport: http(P.rpc), account });
      const hash = await wallet.writeContract({ address: k.hooks, abi, functionName: "sweepPoolFees", args: [id, 0n] });
      if ((await P.pub.waitForTransactionReceipt({ hash })).status !== "success") throw new Error("sweep failed");
    };
    const skip = async (seconds: number) => { await Promise.all([B.skip(seconds), P.skip(seconds)]); };
    return {
      gh, chain, bot, feed, site, pad, bankrPad, launchpadId, treasury, ponsPad, pub: B.pub, ponsPub: P.pub, rpc: B.rpc, ponsRpc: P.rpc,
      botKey: botWallet.key, trade, sweep, skip, stop,
    };
  } catch (e) {
    stop();
    throw e;
  }
}
