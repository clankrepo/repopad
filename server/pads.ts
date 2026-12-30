// The launchpads a coin can be launched on, and everything about them that isn't a setting.
export type PadId = "clanker" | "pons" | "stonkfun";
export type PadInfo = {
  name: string; network: string; explorer: string;
  /** DexScreener's name for the network. */
  dex: string;
  /** A coin's trading page is this plus its address. */
  trade: string;
  coin: "ETH" | "SOL"; decimals: number;
  /** The smallest amount an owner can collect. */
  min?: number;
};
export const PADS: Record<PadId, PadInfo> = {
  clanker: { name: "Clanker", network: "Base", explorer: "https://basescan.org", dex: "base", trade: "https://www.clanker.world/clanker/", coin: "ETH", decimals: 18 },
  pons: { name: "Pons", network: "Robinhood Chain", explorer: "https://robinhoodchain.blockscout.com", dex: "robinhood", trade: "https://ponsfamily.com/launchpad/", coin: "ETH", decimals: 18 },
  stonkfun: { name: "StonkFun", network: "Solana", explorer: "https://solscan.io", dex: "solana", trade: "https://stonkfun.xyz/token/", coin: "SOL", decimals: 9, min: 10_000_000 },
};
export const describe = (repo: string) => `The coin of github.com/${repo}, launched by the repo's owner.`;
