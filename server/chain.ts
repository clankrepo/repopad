import {
  createPublicClient, createWalletClient, encodeAbiParameters, erc20Abi, keccak256, parseEventLogs,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { factoryAbi, padAbi } from "./abi.ts";
import { mineSalt } from "./mine.ts";
import { rpc } from "./rpc.ts";
import type { Store } from "./store.ts";

export type Coin = {
  repoId: string; accountId: string; repo: string; token: Address; launchedAt: number;
  name: string; symbol: string; feesWei: string;
  /** Market value of the whole supply in ETH, read from the pool. */
  capEth: number;
};
export type Payout = { current: Address | null; pending: Address | null; readyAt: number };

const ZERO = "0x0000000000000000000000000000000000000000";
const STATE_VIEW = "0xa3c0c9b65bad0b08107aa264b0f3db444b867a71"; // Uniswap v4 StateView on Base
const slot0Abi = [{ type: "function", name: "getSlot0", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "uint160" }, { type: "int24" }, { type: "uint24" }, { type: "uint24" }] }] as const;
const orNull = (a: Address) => (a === ZERO ? null : a);

/** ETH is always currency0, so the pool's price is coins per ETH. */
function capEth(slot0: unknown, supply: unknown): number {
  const root = Array.isArray(slot0) ? Number(slot0[0]) / 2 ** 96 : 0;
  return root > 0 && typeof supply === "bigint" ? Number(supply) / 1e18 / root ** 2 : 0;
}

export class Chain {
  readonly pad: Address;
  private store: Store;
  private client;
  private wallet;
  private cache: { at: number; coins: Promise<Coin[]> } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(urls: string, pad: Address, botKey: Hex, store: Store) {
    this.pad = pad;
    this.store = store;
    const transport = rpc(urls);
    this.client = createPublicClient({ chain: base, transport, pollingInterval: 1_000 });
    this.wallet = createWalletClient({ chain: base, transport, account: privateKeyToAccount(botKey) });
  }

  /** One transaction at a time, here and on every other machine, so nonces never collide. */
  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const release = await this.store.lock("wallet", 180_000, 60_000);
      if (!release) throw new Error("the wallet is busy");
      try { return await job(); } finally { await release(); }
    };
    const run = this.queue.then(locked, locked);
    this.queue = run.catch(() => {});
    return run;
  }

  private async confirmed(hash: Hex) {
    const receipt = await this.client.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new Error(`transaction ${hash} failed`);
    this.cache = null;
    return receipt;
  }

  /** The parts of a Clanker pool's id that are the same for every coin. */
  private pool: Promise<{ hook: Address; tickSpacing: number }> | null = null;
  private poolId = async (token: Address) => {
    this.pool ??= (async () => {
      const factory = await this.client.readContract({ address: this.pad, abi: padAbi, functionName: "factory" });
      const [hook, tickSpacing] = await Promise.all([
        this.client.readContract({ address: factory, abi: factoryAbi, functionName: "hook" }),
        this.client.readContract({ address: factory, abi: factoryAbi, functionName: "tickSpacing" }),
      ]);
      return { hook, tickSpacing };
    })().catch((e) => { this.pool = null; throw e; });
    const { hook, tickSpacing } = await this.pool;
    return keccak256(encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [ZERO, token, 0, tickSpacing, hook],
    ));
  };

  isLaunched = (repoId: number) =>
    this.client.readContract({ address: this.pad, abi: padAbi, functionName: "isLaunched", args: [BigInt(repoId)] });

  async tokenOf(repoId: number): Promise<Address> {
    const c = await this.client.readContract({
      address: this.pad, abi: padAbi, functionName: "coinOf", args: [BigInt(repoId)],
    });
    return c.token;
  }

  /** Reads the chain directly, not the page cache, so quick repeats are counted. */
  async launchesInLastDay(accountId: number): Promise<number> {
    const since = Date.now() / 1000 - 86_400;
    return (await this.readCoins()).filter((c) => c.accountId === String(accountId) && c.launchedAt > since).length;
  }

  /** Whether the pad's limit for this UTC day still has room. The contract enforces it either way. */
  async roomToday(): Promise<boolean> {
    const at = { address: this.pad, abi: padAbi } as const;
    const { timestamp } = await this.client.getBlock();
    const [used, limit] = await Promise.all([
      this.client.readContract({ ...at, functionName: "launchesOn", args: [timestamp / 86_400n] }),
      this.client.readContract({ ...at, functionName: "dailyLimit" }),
    ]);
    return Number(used) < Number(limit);
  }

  launch(i: { repoId: number; accountId: number; repo: string; name: string; symbol: string; contractURI: string }) {
    return this.inTurn(async (): Promise<Address> => {
      const factory = await this.client.readContract({
        address: this.pad, abi: padAbi, functionName: "factory",
      });
      const f = { address: factory, abi: factoryAbi } as const;
      const [configVersion, deployer, fee, block] = await Promise.all([
        this.client.readContract({ ...f, functionName: "configVersion" }),
        this.client.readContract({ ...f, functionName: "tokenDeployer" }),
        this.client.readContract({ ...f, functionName: "nativeLaunchFee" }),
        this.client.getBlock(),
      ]);
      // Launches are sponsored: if Clanker ever starts charging, stop instead of spending quietly.
      if (fee !== 0n) throw new Error("Clanker now charges a launch fee");
      const input = {
        repoId: BigInt(i.repoId), accountId: BigInt(i.accountId), repo: i.repo, tokenName: i.name, symbol: i.symbol,
        contractURI: i.contractURI, salt: `0x${"00".repeat(32)}` as Hex, configVersion, deadline: block.timestamp + 600n,
      };
      const params = await this.client.readContract({
        address: this.pad, abi: padAbi, functionName: "previewLaunchParams", args: [input],
      });
      const hash = await this.client.readContract({ ...f, functionName: "launchTokenInitCodeHash", args: [params] });
      input.salt = (await mineSalt(this.pad, deployer, hash)).salt;
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: padAbi, functionName: "launch", args: [input],
      });
      const receipt = await this.confirmed(await this.wallet.writeContract(request));
      const log = parseEventLogs({ abi: padAbi, eventName: "Launched", logs: receipt.logs })[0];
      if (!log) throw new Error("no Launched event");
      return log.args.token;
    });
  }

  requestPayout(accountId: number, to: Address) {
    return this.inTurn(async () => {
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: padAbi, functionName: "requestPayout", args: [BigInt(accountId), to],
      });
      await this.confirmed(await this.wallet.writeContract(request));
    });
  }

  pay(repoId: string) {
    return this.inTurn(async () => {
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: padAbi, functionName: "pay", args: [BigInt(repoId)],
      });
      await this.confirmed(await this.wallet.writeContract(request));
    });
  }

  async payoutOf(accountId: number): Promise<Payout> {
    const [current, pending, readyAt] = await this.client.readContract({
      address: this.pad, abi: padAbi, functionName: "payoutOf", args: [BigInt(accountId)],
    });
    return { current: orNull(current), pending: orNull(pending), readyAt: Number(readyAt) };
  }

  /** Every coin, newest first. Kept for 10 seconds so page views don't turn into RPC calls. */
  coins(): Promise<Coin[]> {
    if (!this.cache || Date.now() - this.cache.at > 10_000) {
      const coins = this.readCoins();
      const entry = { at: Date.now(), coins };
      this.cache = entry;
      coins.catch(() => { if (this.cache === entry) this.cache = null; });
    }
    return this.cache.coins;
  }

  private async readCoins(): Promise<Coin[]> {
    const out: Coin[] = [];
    for (let offset = 0n; ; offset += 100n) {
      const [list, fees] = await this.client.readContract({
        address: this.pad, abi: padAbi, functionName: "latest", args: [offset, 100n],
      });
      if (list.length === 0) break;
      const ids = await Promise.all(list.map((c) => this.poolId(c.token)));
      const prices = await this.client.multicall({
        contracts: list.flatMap((c, i) => [
          { address: STATE_VIEW, abi: slot0Abi, functionName: "getSlot0", args: [ids[i]!] } as const,
          { address: c.token, abi: erc20Abi, functionName: "totalSupply" } as const,
        ]),
      });
      const meta = await this.client.multicall({
        allowFailure: false,
        contracts: list.flatMap((c) => [
          { address: c.token, abi: erc20Abi, functionName: "name" } as const,
          { address: c.token, abi: erc20Abi, functionName: "symbol" } as const,
        ]),
      });
      list.forEach((c, n) => out.push({
        repoId: String(c.repoId), accountId: String(c.accountId), repo: c.repo, token: c.token,
        launchedAt: Number(c.launchedAt), name: String(meta[n * 2]), symbol: String(meta[n * 2 + 1]), feesWei: String(fees[n]),
        capEth: capEth(prices[n * 2]?.result, prices[n * 2 + 1]?.result),
      }));
      if (list.length < 100) break;
    }
    return out;
  }
}
