import {
  bytesToHex, getAddress, isAddress, createPublicClient, createWalletClient, encodeAbiParameters, erc20Abi, formatEther, keccak256, parseEther,
  parseEventLogs, type Address, type Chain as Network, type Hex, type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, robinhood } from "viem/chains";
import { createLaunchClient, percentToPips } from "@bankr/launch-sdk";
import { padAuthorizer } from "@bankr/launch-sdk/server";
import { bankrFactoryAbi, bankrPadAbi, factoryAbi, padAbi, ponsFactoryAbi, ponsPadAbi } from "./abi.ts";
import type { Bounty, Person } from "./book.ts";
import { mineSalt } from "./mine.ts";
import { brief } from "./log.ts";
import type { PadId } from "./pads.ts";
import { rpc } from "./rpc.ts";
import type { Store } from "./store.ts";

export type Coin = {
  pad: PadId;
  repoId: string; accountId: string; repo: string; token: string; launchedAt: number;
  name: string; symbol: string; 
  /** What the owner can collect, in the coin's smallest unit. */
  fees: string;
  /** Market value of the whole supply in the network's own coin, read from the pool. */
  cap: number;
  /** A withdrawal that has been asked for but not sent yet. */
  waiting?: { who: string; amount: string; to: string; readyAt: number; multisig?: string; index?: string };
  /** Everything nobody has collected yet, after ClankRepo's part. The same as `fees` if that isn't set. */
  uncollected?: string;
  /** What each GitHub account can collect, by id. Not set where only the owner can. */
  due?: Record<string, string>;
  /** Who the owner shares new fees with. */
  split?: Person[];
  bounties?: { issue: number; amount: string }[];
};
export type Payout = { current: string | null; pending: string | null; readyAt: number };

/** Shares and bounties, paid from one coin's fees. Amounts are in the coin's smallest unit. */
export type Fund = {
  /** The account that launched this repo's coin here. */
  ownerOf(repoId: number): Promise<number | null>;
  split(repoId: number, people: Person[]): Promise<void>;
  /** Sets money aside from what the owner could collect. Asking again for the same comment changes nothing. */
  reserve(repoId: number, issue: number, amount: bigint, by: { node: string; comment: number }): Promise<{ ok: true } | { ok: false; has?: string; short?: string }>;
  /** Gives it back to the owner. null if there's nothing to cancel. */
  cancel(repoId: number, issue: number): Promise<string | null>;
  /** Without a person it goes back to the owner. */
  award(repoId: number, issue: number, to: { id: number; login: string; pr: number } | null): Promise<void>;
  lost(repoId: number, issue: number, gone: boolean): Promise<void>;
  announced(repoId: number, issue: number): Promise<void>;
  bounties(): Promise<(Bounty & { repoId: number; issue: number; repo: string; owner: number })[]>;
};

/** What the bot and the site need from a launchpad, whichever network it's on. */
export interface Pad {
  readonly id: PadId;
  launch(i: LaunchOrder): Promise<string>;
  isLaunched(repoId: number): Promise<boolean>;
  tokenOf(repoId: number): Promise<string>;
  launchesInLastDay(accountId: number): Promise<number>;
  today(): Promise<{ used: number; limit: number }>;
  coins(): Promise<Coin[]>;
  payoutOf(accountId: number): Promise<Payout>;
  /** The address written properly, or null if fees can't be sent there. */
  walletAddress(text: string): Promise<string | null>;
  requestPayout(accountId: number, to: string): Promise<void>;
  pay(repoId: string, who?: number): Promise<void>;
  /** Only launchpads where our server divides the fees can share them. */
  readonly fund?: Fund;
  planned?(repoId: string): Promise<Pick<Coin, "repoId" | "accountId" | "repo" | "name" | "symbol"> & { description?: string } | null>;
  settle?(): Promise<void>;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const extsloadAbi = [{ type: "function", name: "extsload", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bytes32" }] }] as const;
const ZERO_SLOT: Hex = `0x${"00".repeat(32)}`;
const orNull = (a: Address) => (a === ZERO ? null : a);

/** A pool's price is currency1 per currency0. */
function capEth(slot0: unknown, supply: unknown, ethFirst: boolean): number {
  const root = typeof slot0 === "string" ? Number(BigInt(slot0) & ((1n << 160n) - 1n)) / 2 ** 96 : 0;
  return root > 0 && typeof supply === "bigint" ? (Number(supply) / 1e18) * (ethFirst ? root ** -2 : root ** 2) : 0;
}

export type LaunchOrder = {
  repoId: number; accountId: number; repo: string; name: string; symbol: string;
  contractURI: string; logo: string; description: string;
};
type PoolKey = { hook: Address; fee: number; tickSpacing: number };
type Pool = { id: Hex; ethFirst: boolean };

/** A Uniswap v4 pool pairing ETH (always currency0) with a coin. */
const ethPool = (token: Address, k: PoolKey): Pool => ({ ethFirst: true, id: keccak256(encodeAbiParameters(
  [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
  [ZERO, token, k.fee, k.tickSpacing, k.hook],
)) });
/** Where Uniswap's PoolManager keeps a pool's price. */
const priceSlot = (id: Hex) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [id, 6n]));

/** One of our contracts. They all have the same payout functions and views, so only launching and pools differ. */
export abstract class Chain implements Pad {
  abstract readonly id: PadId;
  readonly pad: Address;
  private network: number;
  private store: Store;
  protected client;
  protected wallet;
  private cache: { at: number; coins: Promise<Coin[]> } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(network: Network, urls: string, pad: Address, botKey: Hex, store: Store) {
    this.pad = pad;
    this.network = network.id; // launchpads on one network share the bot's wallet there
    this.store = store;
    const transport = rpc(urls);
    this.client = createPublicClient({ chain: network, transport, pollingInterval: 1_000 });
    this.wallet = createWalletClient({ chain: network, transport, account: privateKeyToAccount(botKey) });
  }

  protected abstract pools(tokens: Address[]): Promise<{ manager: Address; list: Pool[] }>;
  abstract launch(i: LaunchOrder): Promise<Address>;

  /** One transaction at a time, here and on every other machine, so nonces never collide. */
  protected inTurn<T>(job: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const release = await this.store.lock(this.network === base.id ? "wallet" : `wallet:${this.id}`, 180_000, 60_000);
      if (!release) throw new Error("the wallet is busy");
      try { return await job(); } finally { await release(); }
    };
    const run = this.queue.then(locked, locked);
    this.queue = run.catch(() => {});
    return run;
  }

  protected async confirmed(hash: Hex) {
    const receipt = await this.client.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== "success") throw new Error(`transaction ${hash} failed`);
    this.cache = null;
    return receipt;
  }

  protected launched(receipt: TransactionReceipt): Address {
    const log = parseEventLogs({ abi: padAbi, eventName: "Launched", logs: receipt.logs })[0];
    if (!log) throw new Error("no Launched event");
    return log.args.token;
  }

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

  /** Launches so far this UTC day, and the most the contract allows. */
  async today(): Promise<{ used: number; limit: number }> {
    const at = { address: this.pad, abi: padAbi } as const;
    const { timestamp } = await this.client.getBlock();
    const [used, limit] = await Promise.all([
      this.client.readContract({ ...at, functionName: "launchesOn", args: [timestamp / 86_400n] }),
      this.client.readContract({ ...at, functionName: "dailyLimit" }),
    ]);
    return { used: Number(used), limit: Number(limit) };
  }

  async walletAddress(text: string) {
    return isAddress(text) && !/^0x0{40}$/.test(text) && text.toLowerCase() !== this.pad.toLowerCase() ? getAddress(text) : null;
  }

  requestPayout(accountId: number, to: string) {
    return this.inTurn(async () => {
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: padAbi, functionName: "requestPayout", args: [BigInt(accountId), getAddress(to)],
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
      // a coin without a price still belongs in the list
      const pools = await this.pools(list.map((c) => c.token)).catch((e) => { console.error(`${this.id} pools:`, brief(e)); return null; });
      const prices = await this.client.multicall({
        contracts: list.flatMap((c, i) => [
          {
            address: pools?.manager ?? c.token, abi: extsloadAbi, functionName: "extsload",
            args: [pools ? priceSlot(pools.list[i]!.id) : ZERO_SLOT],
          } as const,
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
        pad: this.id, repoId: String(c.repoId), accountId: String(c.accountId), repo: c.repo, token: c.token,
        launchedAt: Number(c.launchedAt), name: String(meta[n * 2]), symbol: String(meta[n * 2 + 1]), fees: String(fees[n]),
        cap: capEth(prices[n * 2]?.result, prices[n * 2 + 1]?.result, pools?.list[n]!.ethFirst ?? true),
      }));
      if (list.length < 100) break;
    }
    return out;
  }
}

export class ClankerChain extends Chain {
  readonly id = "clanker";
  constructor(urls: string, pad: Address, botKey: Hex, store: Store) { super(base, urls, pad, botKey, store); }

  /** Every Clanker v5 pool has the same settings. */
  private shared: Promise<{ manager: Address; key: PoolKey }> | null = null;
  protected async pools(tokens: Address[]) {
    this.shared ??= (async () => {
      const address = await this.client.readContract({ address: this.pad, abi: padAbi, functionName: "factory" });
      const [manager, hook, tickSpacing] = await Promise.all([
        this.client.readContract({ address, abi: factoryAbi, functionName: "poolManager" }),
        this.client.readContract({ address, abi: factoryAbi, functionName: "hook" }),
        this.client.readContract({ address, abi: factoryAbi, functionName: "tickSpacing" }),
      ]);
      return { manager, key: { hook, fee: 0, tickSpacing } };
    })().catch((e) => { this.shared = null; throw e; });
    const { manager, key } = await this.shared;
    return { manager, list: tokens.map((t) => ethPool(t, key)) };
  }

  launch(i: LaunchOrder) {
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
        contractURI: i.contractURI, salt: ZERO_SLOT, configVersion, deadline: block.timestamp + 600n,
      };
      const params = await this.client.readContract({
        address: this.pad, abi: padAbi, functionName: "previewLaunchParams", args: [input],
      });
      const hash = await this.client.readContract({ ...f, functionName: "launchTokenInitCodeHash", args: [params] });
      input.salt = (await mineSalt(this.pad, deployer, hash)).salt;
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: padAbi, functionName: "launch", args: [input],
      });
      return this.launched(await this.confirmed(await this.wallet.writeContract(request)));
    });
  }
}

/** 2% a trade. Buys start at 40% and fall to that within 30 seconds, against snipers; selling never costs more. */
const BANKR_FEES = {
  buy: { startPips: percentToPips("40"), steadyPips: percentToPips("2"), decaySecs: 30 },
  sell: { startPips: percentToPips("2"), steadyPips: percentToPips("2"), decaySecs: 0 },
};

/** Coins on ClankRepo's own Bankr launchpad. Its limits, set by scripts/bankr-setup.ts, fix every coin's fees. */
export class BankrChain extends Chain {
  readonly id = "bankr";
  private sdk;
  private launchpadId: bigint;
  constructor(urls: string, pad: Address, launchpadId: bigint, botKey: Hex, store: Store, fork = false) {
    super(base, urls, pad, botKey, store);
    this.launchpadId = launchpadId;
    // the launchpad only takes launches this key has signed
    this.sdk = createLaunchClient({
      chain: "base", publicClient: this.client, fork, authorizer: padAuthorizer({ account: privateKeyToAccount(botKey), chain: "base", launchpadId }),
    });
  }

  private factory = () => this.client.readContract({ address: this.pad, abi: padAbi, functionName: "factory" });

  private known = new Map<Address, Pool>();
  private manager: Address | null = null;
  protected async pools(tokens: Address[]) {
    const at = { address: await this.factory(), abi: bankrFactoryAbi } as const;
    this.manager ??= await this.client.readContract({ ...at, functionName: "poolManager" });
    const fresh = tokens.filter((t) => !this.known.has(t));
    const got = await this.client.multicall({
      allowFailure: false, contracts: fresh.map((t) => ({ ...at, functionName: "poolOf", args: [t] }) as const),
    });
    fresh.forEach((t, n) => {
      const [id, key] = got[n]!;
      this.known.set(t, { id, ethFirst: key.currency1.toLowerCase() === t.toLowerCase() });
    });
    return { manager: this.manager, list: tokens.map((t) => this.known.get(t)!) };
  }

  launch(i: LaunchOrder) {
    return this.inTurn(async (): Promise<Address> => {
      const repoId = BigInt(i.repoId);
      const vault = await this.client.readContract({ address: this.pad, abi: bankrPadAbi, functionName: "vaultOf", args: [repoId] });
      const plan = await this.sdk.plan({
        name: i.name, symbol: i.symbol, metadataUri: i.contractURI, launcher: this.pad, launchpadId: this.launchpadId, feeRecipient: vault,
        fees: BANKR_FEES,
      });
      // Launches are sponsored: only gas is ever paid
      if (plan.value !== 0n) throw new Error("Bankr now charges for a launch");
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: bankrPadAbi, functionName: "launch",
        args: [{ repoId, accountId: BigInt(i.accountId), repo: i.repo, launchCall: this.sdk.buildLaunchTx(plan).data }],
      });
      return this.launched(await this.confirmed(await this.wallet.writeContract(request)));
    });
  }
}

/** Pons charges a flat fee per launch, which the bot pays. Above this, stop instead of spending quietly. */
const MAX_PONS_FEE = parseEther("0.001");

export class PonsChain extends Chain {
  readonly id = "pons";
  constructor(urls: string, pad: Address, botKey: Hex, store: Store) { super(robinhood, urls, pad, botKey, store); }

  private factory = () => this.client.readContract({ address: this.pad, abi: padAbi, functionName: "factory" });

  /** A Pons coin keeps the hook and pool settings it launched with, even if Pons changes them for later ones. */
  private keys = new Map<Address, PoolKey>();
  private manager: Address | null = null;
  protected async pools(tokens: Address[]) {
    const address = await this.factory();
    this.manager ??= await this.client.readContract({ address, abi: ponsFactoryAbi, functionName: "poolManager" });
    const fresh = tokens.filter((t) => !this.keys.has(t));
    const got = await this.client.multicall({
      allowFailure: false,
      contracts: fresh.flatMap((t) => [
        { address, abi: ponsFactoryAbi, functionName: "hookOf", args: [t] } as const,
        { address, abi: ponsFactoryAbi, functionName: "getLaunchedToken", args: [t] } as const,
      ]),
    });
    fresh.forEach((t, n) => {
      const l = got[n * 2 + 1] as { poolFee: number; tickSpacing: number };
      this.keys.set(t, { hook: got[n * 2] as Address, fee: l.poolFee, tickSpacing: l.tickSpacing });
    });
    return { manager: this.manager, list: tokens.map((t) => ethPool(t, this.keys.get(t)!)) };
  }

  launch(i: LaunchOrder) {
    return this.inTurn(async (): Promise<Address> => {
      const f = { address: await this.factory(), abi: ponsFactoryAbi } as const;
      const [fee, expectedEconomics] = await Promise.all([
        this.client.readContract({ ...f, functionName: "launchFee" }),
        this.client.readContract({ ...f, functionName: "previewLaunchEconomics", args: [0n, ZERO] }),
      ]);
      if (fee > MAX_PONS_FEE) throw new Error(`Pons now charges ${formatEther(fee)} ETH per launch`);
      const { request } = await this.client.simulateContract({
        account: this.wallet.account, address: this.pad, abi: ponsPadAbi, functionName: "launch", value: fee,
        args: [{
          repoId: BigInt(i.repoId), accountId: BigInt(i.accountId), repo: i.repo, tokenName: i.name, symbol: i.symbol,
          logo: i.logo, description: i.description, expectedEconomics, salt: bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
        }],
      });
      return this.launched(await this.confirmed(await this.wallet.writeContract(request)));
    });
  }
}
