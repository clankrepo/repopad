// StonkFun, on Solana. It collects creator fees itself and sends them to each coin's vault as plain SOL.
import type { AccountInfo, Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { LaunchOrder } from "./chain.ts";
import { capSol, initialize, poolOf, raiseFrom } from "./launchlab.ts";
import { SolanaPad, type SolanaOptions } from "./solana.ts";
import type { Store } from "./store.ts";

export class StonkPad extends SolanaPad {
  readonly id = "stonkfun";
  protected readonly label = "clankrepo";
  private api: string;

  constructor(rpc: Connection, bot: Keypair, store: Store, o: SolanaOptions & { api?: string }) {
    super(rpc, bot, store, o);
    this.api = o.api?.trim() || "https://stonkfun.xyz/api/public/v1";
  }

  protected async opening(i: LaunchOrder, at: { payer: PublicKey; vault: PublicKey; mint: PublicKey }) {
    const r = await fetch(`${this.api}/launchlab/pricing?quoteMint=So11111111111111111111111111111111111111112`, {
      headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`StonkFun's pricing answered ${r.status}`);
    const raise = raiseFrom(((await r.json()) as any).data);
    return initialize({ payer: at.payer, creator: at.vault, mint: at.mint, name: i.name, symbol: i.symbol, uri: i.contractURI, raise });
  }

  protected watched = (mint: PublicKey) => [poolOf(mint)];
  protected earned = ([pool]: (AccountInfo<Buffer> | null)[]) => ({ cap: capSol(pool?.data), owed: 0n, bring: () => [] });
}
