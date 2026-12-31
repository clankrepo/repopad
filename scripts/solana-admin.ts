// node scripts/solana-admin.ts                    lists Solana withdrawals that are on their way
// node scripts/solana-admin.ts cancel <repo id> <stonkfun, pumpfun or clankrepo>   stops one. Needs SOLANA_ADMIN_KEY_FILE, a Solana key file, and SOLANA_RPC_URL
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import * as squads from "@sqds/multisig";
import type { Coin } from "../server/chain.ts";
import { solanaRpc } from "../server/solana.ts";

const site = process.env.SITE_URL ?? "https://www.clankrepo.xyz";
const coins = ((await (await fetch(`${site}/api/coins`)).json()) as Coin[]).filter((c) => c.waiting);
const [what, id, pad] = process.argv.slice(2);
if (!what) {
  for (const c of coins) console.log(`repo ${c.repoId} (${c.repo}, $${c.symbol} on ${c.pad}): ${Number(c.waiting!.amount) / 1e9} SOL to ${c.waiting!.to}, from ${new Date(c.waiting!.readyAt * 1000).toISOString()}`);
  if (!coins.length) console.log("Nothing is on its way.");
} else {
  const w = coins.find((c) => c.repoId === id && c.pad === pad)?.waiting;
  if (what !== "cancel" || !w?.multisig) throw new Error("There's no such withdrawal");
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.SOLANA_ADMIN_KEY_FILE!, "utf8"))));
  const rpc = solanaRpc(process.env.SOLANA_RPC_URL!);
  const tx = new Transaction().add(squads.instructions.proposalCancelV2({ multisigPda: new PublicKey(w.multisig), transactionIndex: BigInt(w.index!), member: admin.publicKey }));
  tx.recentBlockhash = (await rpc.getLatestBlockhash()).blockhash;
  tx.feePayer = admin.publicKey;
  tx.sign(admin);
  console.log(`Sent: https://solscan.io/tx/${await rpc.sendRawTransaction(tx.serialize())}\nRun this again without "cancel" in a minute to check that it's gone.`);
}
