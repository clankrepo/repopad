// Reads the contract's events and sends the ones that matter to Telegram. It holds no wallet key and shares nothing
// with the bot, so run it on a different machine: whoever breaks into the bot can't then switch it off.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { formatEther, type Address, type PublicClient } from "viem";
import { padAbi } from "./abi.ts";
import { brief } from "./log.ts";
import { PADS, type PadId } from "./pads.ts";

const STEP = 2_000n;
const DAY = 86_400_000;
const BLIND_AFTER = 10 * 60_000;
type Saved = { next: string; lastHello: number };

export class Watcher {
  private o: {
    client: Pick<PublicClient, "getBlockNumber" | "getContractEvents" | "readContract">;
    pad: Address; on?: PadId; send: (text: string) => Promise<unknown>; stateFile: string; startBlock: bigint;
    log?: (s: string) => void; now?: () => number;
  };
  private state: Saved;
  private lastGood: number;
  private warned = false;
  private at;
  private where: string;

  constructor(o: Watcher["o"]) {
    this.o = o;
    this.at = PADS[o.on ?? "clanker"];
    this.where = o.on === "bankr" ? "Base (Bankr)" : this.at.network; // Clanker is on Base too
    this.lastGood = this.now();
    try {
      this.state = JSON.parse(readFileSync(o.stateFile, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      this.state = { next: String(o.startBlock), lastHello: 0 };
    }
  }
  private now = () => (this.o.now ?? Date.now)();
  private save() {
    mkdirSync(dirname(this.o.stateFile), { recursive: true });
    writeFileSync(this.o.stateFile + ".tmp", JSON.stringify(this.state));
    renameSync(this.o.stateFile + ".tmp", this.o.stateFile);
  }

  /** A block range is only passed once its alerts are delivered, so a failure repeats an alert instead of losing it. */
  async tick() {
    try {
      const head = await this.o.client.getBlockNumber({ cacheTime: 0 });
      while (BigInt(this.state.next) <= head) {
        const fromBlock = BigInt(this.state.next);
        const toBlock = fromBlock + STEP - 1n < head ? fromBlock + STEP - 1n : head;
        const events = await this.o.client.getContractEvents({ address: this.o.pad, abi: padAbi, fromBlock, toBlock, strict: true });
        for (const e of events) {
          const text = await this.describe(e);
          if (text) await this.o.send(`${text}\n\nTransaction: ${this.at.explorer}/tx/${e.transactionHash}`);
        }
        this.state.next = String(toBlock + 1n);
        this.save();
      }
      this.lastGood = this.now();
      if (this.warned) {
        await this.o.send(`✅ Watching ${this.where} again. Anything missed has now been checked.`);
        this.warned = false;
      }
      // a daily sign of life, so silence is a warning too
      if (this.now() - this.state.lastHello > DAY) {
        await this.o.send(`ClankRepo alerts for ${this.where} are working. You'll get this once a day. If it stops coming, check the watcher.`);
        this.state.lastHello = this.now();
        this.save();
      }
    } catch (e) {
      this.o.log?.(brief(e));
      if (!this.warned && this.now() - this.lastGood > BLIND_AFTER) {
        await this.o.send(`⚠️ The watcher hasn't been able to read ${this.where} for 10 minutes. You won't get alerts from it until it recovers.`)
          .then(() => { this.warned = true; }, () => {});
      }
    }
  }

  private async describe(e: { eventName: string; args: any }): Promise<string | null> {
    const a = e.args;
    switch (e.eventName) {
      case "PayoutRequested": {
        const [{ repos, fees }, [current]] = await Promise.all([this.account(a.accountId), this.payout(a.accountId)]);
        const first = /^0x0{40}$/.test(current);
        const at = new Date(Number(a.readyAt) * 1000).toISOString().slice(0, 16).replace("T", " ");
        return `🔔 ${first ? "First payout wallet requested" : "Payout wallet CHANGE requested"} on ${this.where}\n\n` +
          `GitHub account: ${a.accountId}\nRepos: ${repos.slice(0, 5).join(", ") || "none"}\nFees waiting: ${fees} ETH\n` +
          (first ? "" : `Current wallet: ${current}\n`) +
          `New wallet: ${a.to}\nStarts working: ${at} UTC\n\n` +
          `If this looks wrong, cancel it before then from the admin wallet: cancelPayout(${a.accountId})`;
      }
      case "PayoutCancelled": return `A waiting payout wallet on ${this.where} was cancelled.\n\nGitHub account: ${a.accountId}\nWallet: ${a.to}`;
      case "BotChanged": return `🚨 The bot wallet on ${this.where} was set to ${a.bot}\n\nIf you didn't do this, the admin wallet may be compromised.`;
      case "DailyLimitChanged": return `🚨 The daily launch limit on ${this.where} was set to ${a.limit}\n\nIf you didn't do this, the admin wallet may be compromised.`;
      case "OwnershipTransferStarted":
      case "OwnershipTransferred":
        return `🚨 Admin control on ${this.where} is moving\n\nFrom: ${a.previousOwner}\nTo: ${a.newOwner}\n\nIf you didn't do this, the admin wallet may be compromised.`;
      default: return null; // launches and payments are routine
    }
  }

  private payout = (accountId: bigint) =>
    this.o.client.readContract({ address: this.o.pad, abi: padAbi, functionName: "payoutOf", args: [accountId] });

  private async account(accountId: bigint) {
    const repos: string[] = [];
    let wei = 0n;
    for (let offset = 0n; ; offset += 100n) {
      const [coins, fees] = await this.o.client.readContract({
        address: this.o.pad, abi: padAbi, functionName: "latest", args: [offset, 100n],
      });
      coins.forEach((c, i) => {
        if (c.accountId !== accountId) return;
        repos.push(c.repo);
        wei += fees[i]!;
      });
      if (coins.length < 100) return { repos, fees: formatEther(wei) };
    }
  }
}
