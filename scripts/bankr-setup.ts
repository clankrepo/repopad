// Registers ClankRepo's launchpad on Bankr, on Base, and fixes the terms of every coin on it. Spends Bankr's 0.01 ETH bond.
//
//   PAD_KEY=<admin key> TREASURY=0x… PAD_BOT=0x… BASE_RPC_URL=… node scripts/bankr-setup.ts
//   LAUNCHPAD_ID=<id> as well: skips registering, to finish or repeat the rest.
//
// The admin key becomes the launchpad's operator. A launched coin keeps its terms whatever the operator does later.
import { createLaunchClient, percentToPips } from "@bankr/launch-sdk";
import { createPublicClient, createWalletClient, formatEther, isAddress, isHex, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { rpc } from "../server/rpc.ts";

export async function setupBankr(o: { key: Hex; treasury: Address; bot: Address; rpc: string; launchpadId?: bigint; fork?: boolean; log?: (s: string) => void }): Promise<bigint> {
  const account = privateKeyToAccount(o.key), transport = rpc(o.rpc);
  const pub = createPublicClient({ chain: base, transport, pollingInterval: 1_000 });
  const wallet = createWalletClient({ account, chain: base, transport });
  const client = createLaunchClient({ chain: "base", publicClient: pub, walletClient: wallet, fork: o.fork });
  const { launchpads, settings } = client.contracts();
  const { paused, gated } = await client.status();
  if (paused || gated) throw new Error("Bankr isn't taking other launchpads right now");
  const send = async (what: string, tx: { to: Address; data: Hex; value?: bigint }) => {
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${what} failed: ${hash}`);
    o.log?.(`${what}: ${hash}`);
    return receipt;
  };

  let id = o.launchpadId;
  if (id === undefined) {
    // ClankRepo's 10% of what's left of each fee after Bankr's cut. Bankr pays it straight to the treasury.
    const tx = await launchpads.register({ operator: account.address, payees: [{ address: o.treasury, shareBps: 1_000 }] });
    if (tx.value > parseEther("0.01")) throw new Error(`Bankr's bond is now ${formatEther(tx.value)} ETH`);
    id = launchpads.launchpadIdFromReceipt(await send("Registered", tx));
    o.log?.(`Launchpad ${id}`);
  }
  const is = (n: number) => ({ min: n, max: n, default: n });
  // 2% a trade, all of the creator's side to the repo's owner. The launch itself makes buys start at 40%.
  await send("Set the terms", await launchpads.configure(id, {
    knobs: {
      steadyPips: is(percentToPips("2")), startPips: { min: 0, max: percentToPips("40"), default: percentToPips("40") }, decaySecs: { min: 0, max: 30, default: 30 },
      holdersBps: is(0), autoLpBps: is(0), buybackBps: is(0), vestBps: is(0), devBuyMaxBps: is(0), feeRecipients: is(1),
    },
    switches: { allocations: false, extPresets: false, unlistedQuotes: false, metadataAdmin: false, takeover: false },
  }));
  // last, so that nobody can launch here in between on other terms than these
  await send("Set the signer", await launchpads.setSigner(id, o.bot));

  let pad = await settings.pad(id);
  // a public node can be a few blocks behind
  for (let n = 0; n < 10 && pad.signer?.toLowerCase() !== o.bot.toLowerCase(); n++) {
    await new Promise((r) => setTimeout(r, 2_000));
    pad = await settings.pad(id);
  }
  if (pad.signer?.toLowerCase() !== o.bot.toLowerCase()) throw new Error("the signer isn't the bot");
  if (pad.payees.length !== 1 || pad.payees[0]!.address.toLowerCase() !== o.treasury.toLowerCase()) throw new Error("the treasury isn't the only payee");
  return id;
}

if (import.meta.main) {
  const { PAD_KEY, TREASURY, PAD_BOT, BASE_RPC_URL, LAUNCHPAD_ID } = process.env;
  if (!isHex(PAD_KEY) || !TREASURY || !isAddress(TREASURY) || !PAD_BOT || !isAddress(PAD_BOT) || !BASE_RPC_URL) throw new Error("Set PAD_KEY, TREASURY, PAD_BOT and BASE_RPC_URL");
  const id = await setupBankr({ key: PAD_KEY, treasury: TREASURY, bot: PAD_BOT, rpc: BASE_RPC_URL, launchpadId: LAUNCHPAD_ID ? BigInt(LAUNCHPAD_ID) : undefined, log: console.log });
  console.log(`Done. Set BANKR_LAUNCHPAD_ID=${id}`);
}
