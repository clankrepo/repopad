// The launchpads a coin can be launched on, and everything about them that isn't a setting.
export type PadId = "clanker" | "bankr" | "pons" | "stonkfun" | "pumpfun" | "clankrepo";
export type PadInfo = {
  name: string; network: string; explorer: string;
  /** DexScreener's name for the network. */
  dex: string;
  /** A coin's trading page is this plus its address. */
  trade: string;
  /** The site that page is on, if it isn't the launchpad's own. */
  tradeOn?: string;
  coin: "ETH" | "SOL"; decimals: number;
  /** The smallest amount an owner can collect. */
  min?: number;
  /** An owner's first payout address works at once. */
  instant?: true;
};
export const PADS: Record<PadId, PadInfo> = {
  clanker: { name: "Clanker", network: "Base", explorer: "https://basescan.org", dex: "base", trade: "https://www.clanker.world/clanker/", coin: "ETH", decimals: 18 },
  bankr: { name: "Bankr", network: "Base", explorer: "https://basescan.org", dex: "base", trade: "https://bankr.bot/launches/", coin: "ETH", decimals: 18, instant: true },
  pons: { name: "Pons", network: "Robinhood Chain", explorer: "https://robinhoodchain.blockscout.com", dex: "robinhood", trade: "https://ponsfamily.com/launchpad/", coin: "ETH", decimals: 18 },
  stonkfun: { name: "StonkFun", network: "Solana", explorer: "https://solscan.io", dex: "solana", trade: "https://stonkfun.xyz/token/", coin: "SOL", decimals: 9, min: 10_000_000, instant: true },
  pumpfun: { name: "pump.fun", network: "Solana", explorer: "https://solscan.io", dex: "solana", trade: "https://pump.fun/coin/", coin: "SOL", decimals: 9, min: 10_000_000, instant: true },
  // our own, on Meteora's curve
  clankrepo: { name: "ClankRepo", network: "Solana", explorer: "https://solscan.io", dex: "solana", trade: "https://jup.ag/tokens/", tradeOn: "Jupiter", coin: "SOL", decimals: 9, min: 10_000_000, instant: true },
};
/** What an owner pastes into a README. */
export const badge = (site: string, repoId: string | number, pad: PadId, symbol: string) => `[![$${symbol} on ClankRepo](${site}/badge/${repoId}/${pad}.svg)](${site}/#/coin/${repoId}/${pad})`;
/** A coin's public description: the repo's own words from GitHub, if it has any, then where it came from. */
export const describe = (repo: string, about?: string | null) => {
  const said = (about ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return `${said}${said && !/[.!?]$/.test(said) ? "." : ""} The coin of github.com/${repo}, launched by the repo's owner.`.trim();
};
