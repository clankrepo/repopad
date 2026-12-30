// The launchpads a coin can be launched on, and everything about them that isn't a setting.
export type PadId = "clanker" | "pons";
export type PadInfo = {
  name: string; network: string; explorer: string;
  /** DexScreener's name for the network. */
  dex: string;
  /** A coin's trading page is this plus its address. */
  trade: string;
};
export const PADS: Record<PadId, PadInfo> = {
  clanker: { name: "Clanker", network: "Base", explorer: "https://basescan.org", dex: "base", trade: "https://www.clanker.world/clanker/" },
  pons: { name: "Pons", network: "Robinhood Chain", explorer: "https://robinhoodchain.blockscout.com", dex: "robinhood", trade: "https://ponsfamily.com/launchpad/" },
};
export const describe = (repo: string) => `The coin of github.com/${repo}, launched by the repo's owner.`;
