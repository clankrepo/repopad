// Makes the settings account of our own launchpad, once. They can't be changed afterwards, only replaced for later coins.
// node --env-file=.env scripts/launchpad-config.ts <payer key file>          tries it out and says what it costs
// node --env-file=.env scripts/launchpad-config.ts <payer key file> send     does it, and prints LAUNCHPAD_CONFIG
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createConfig } from "../server/meteora.ts";
import { solanaRpc } from "../server/solana.ts";

const [file, send] = process.argv.slice(2);
if (!file || !process.env.SOLANA_TREASURY) throw new Error("Give a payer key file, and set SOLANA_TREASURY");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8")))), config = Keypair.generate();
const rpc = solanaRpc(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com");
const tx = new Transaction().add(
  ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
  createConfig({ payer: payer.publicKey, config: config.publicKey, treasury: new PublicKey(process.env.SOLANA_TREASURY) }),
);
tx.recentBlockhash = (await rpc.getLatestBlockhash()).blockhash;
tx.feePayer = payer.publicKey;
tx.sign(payer, config);
const before = await rpc.getBalance(payer.publicKey), { value } = await rpc.simulateTransaction(tx, undefined, [payer.publicKey]);
if (value.err) throw new Error(`It would fail: ${JSON.stringify(value.err)}\n${value.logs?.join("\n")}`);
console.log(`Paid by ${payer.publicKey}, which has ${before / 1e9} SOL. It costs ${(before - value.accounts![0]!.lamports) / 1e9} SOL.`);
if (send === "send") {
  const signature = await rpc.sendRawTransaction(tx.serialize());
  console.log(`Sent: https://solscan.io/tx/${signature}`);
  for (let n = 0; n < 60 && !(await rpc.getAccountInfo(config.publicKey)); n++) await new Promise((r) => setTimeout(r, 1_000));
  if (!(await rpc.getAccountInfo(config.publicKey))) throw new Error("It hasn't arrived. Look at the link above before trying again.");
  console.log(`LAUNCHPAD_CONFIG=${config.publicKey}`);
}
