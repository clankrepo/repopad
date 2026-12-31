# Repopad

**Launch a coin for your GitHub repo with one comment. No wallet needed.**

[![Tests](https://github.com/repopad/repopad/actions/workflows/test.yml/badge.svg)](https://github.com/repopad/repopad/actions/workflows/test.yml)
[![$REPO on Repopad](https://www.repopad.dev/badge/1515626639/repopad.svg)](https://www.repopad.dev/#/coin/1515626639/repopad)

[Website](https://www.repopad.dev) · [X](https://x.com/Repopads) · [Rules and fees](docs/rules.md) · [Security](docs/security.md) · [Hosting](docs/hosting.md)

## The Repopad launchpad

Repopad is a launchpad on Solana for open source projects. If you own a public repo, post this on it as an issue or a comment:

```
@Repopad launch FASTDB on repopad
```

The bot checks on GitHub that you own the repo, launches the coin and replies with a link, usually within two minutes. We
pay for the launch. Your trading fees wait under your GitHub account until you sign in and collect them.

| Term | Every coin on Repopad |
|---|---|
| **Trading fee** | 1.25% on every trade, for the life of the coin |
| **Your share** | 0.9% of every trade |
| **Repopad's share** | 0.1% of every trade |
| **Meteora's share** | 0.25% of every trade |
| **Supply** | 1 billion, and nobody can create more |
| **Starting value** | 30 SOL |
| **Trading** | Open from the first minute, on [Jupiter](https://jup.ag) |

**How it works.** Coins start on a bonding curve, run by [Meteora's program](https://docs.meteora.ag/core-products/dbc/what-is-dbc.md),
where the price rises as people buy. Once buyers have put in about 87 SOL, the coin moves to a standard Meteora pool. That
money is locked there for good, and you keep earning 0.9% of every trade.

**Fixed terms.** The fee and the curve come from a
[settings account on Solana](https://solscan.io/account/E9YhiLHBZKqQKpsZTusSPdXK3v8hYS5665tNSfXQTn9o) that nobody can
change, including us. The 90/10 split between you and Repopad is applied by our server when you collect.

## Launch on other launchpads

Repopad is also an aggregator: the same comment can launch your coin on five other launchpads instead. Change the ending to
choose one. Without an ending, the bot uses Clanker.

| Launchpad | Network | End the command with | Fee per trade | Your share |
|---|---|---|---|---|
| **Repopad** | Solana | `on repopad` | 1.25% | 0.9% of the trade |
| Clanker | Base | nothing, or `on clanker` | 2% | 70% of the fee after Clanker's cut. Holders get 20% |
| Bankr | Base | `on bankr` | 2% | 1.26% of the trade |
| Pons | Robinhood Chain | `on pons` | 2% | 1.53% of the trade |
| StonkFun | Solana | `on stonkfun` | 1.25% | 0.45% of the trade |
| pump.fun | Solana | `on pump` | 1.25% at launch | 0.27% of the trade at launch, then it varies |

Repopad keeps 10% of the owner fees on every launchpad. The other launchpads set their own terms, and some can change
them. [Rules and fees](docs/rules.md) has the details, including Bankr's higher fee in the first 30 seconds.

Each repo gets one coin in total, whichever launchpad you choose.

## Commands

| Command | What it does |
|---|---|
| `@Repopad launch FASTDB` | Launches a coin named after the repo |
| `@Repopad launch FASTDB Fast DB on repopad` | Sets the coin's name and the launchpad |
| `@Repopad split @ann 20% @ben 10%` | Shares your new fees with other people |
| `@Repopad bounty 0.5 SOL` | On an issue: pays whoever writes the merged pull request that closes it |
| `@Repopad stats` | Replies with the price, market cap and fees. Anyone can ask |

`split` and `bounty` work for coins on Solana.

To add a logo, attach a picture to the launch comment. To add a description and links, write them under the command:

```
@Repopad launch FASTDB Fast DB on repopad
description: A key-value store that fits in one file
website: https://fastdb.dev
x: @fastdb
telegram: @fastdbchat
```

The name, ticker, logo, description and links can't be changed after launch.

## Who can launch

- The repo must be public, contain code, and not be a fork.
- It must belong to a personal account. Organization repos aren't supported yet.
- Each GitHub account can launch up to 3 coins a day.

## Collect your fees

Sign in with GitHub at [repopad.dev](https://www.repopad.dev/#/collect), add a wallet address and press Collect. Each
launchpad has its own payout address. On the Solana launchpads you can collect from 0.01 SOL.

## Security

Repopad is live and has **not been independently audited**. On Solana, each coin's fees go to its own
[Squads](https://squads.so) vault, which our server operates. That means you trust Repopad's server and its keys, as well
as the launchpad you choose. [Security and trust](docs/security.md) lists what each party can and can't do.

Coins can lose all their value. Owning one doesn't give you a share of the project.

## Contracts

| | Network | Address |
|---|---|---|
| Launchpad settings | Solana | [`E9YhiLHBZKqQKpsZTusSPdXK3v8hYS5665tNSfXQTn9o`](https://solscan.io/account/E9YhiLHBZKqQKpsZTusSPdXK3v8hYS5665tNSfXQTn9o) |
| ClankRepoPad (Clanker) | Base | [`0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce`](https://basescan.org/address/0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce) |
| BankrRepoPad (Bankr) | Base | [`0xeAe166Ab4A15D47695709358dC2AFE13e4aF6A4e`](https://basescan.org/address/0xeAe166Ab4A15D47695709358dC2AFE13e4aF6A4e) |
| PonsRepoPad (Pons) | Robinhood Chain | [`0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce`](https://robinhoodchain.blockscout.com/address/0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce) |

Repopad was first called ClankRepo, and the contracts keep that name.

## Development

You need Node 24 or later and [Foundry](https://getfoundry.sh).

```sh
npm install
(cd contracts && forge build)
npm run demo                      # a local copy of the site at http://localhost:8787, with pretend GitHub and forked chains
```

Tests:

```sh
npm run typecheck && npm test     # the Solana tests need Linux or macOS. GitHub also runs them on every push
npm run test:e2e                  # from the comment to the payout, on forked chains
(cd contracts && forge test)      # the fork tests are skipped without an RPC address

# the fork tests
cd contracts
BASE_RPC_URL=https://mainnet.base.org forge test --match-contract ClankRepoFork -vv
PONS_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-contract PonsRepoFork -vv
```

| Folder | What's in it |
|---|---|
| `server/` | The bot, the site's API and one module per launchpad. Ours is [`server/meteora.ts`](server/meteora.ts) |
| `web/` | The site |
| `contracts/` | The contracts on Base and Robinhood Chain |
| `scripts/` | Setup, build and admin tools |
| `demo/` | The local demo, and the pretend networks the tests use |

To run your own copy, see [Hosting and deployment](docs/hosting.md).

---

Not affiliated with GitHub, Clanker, Bankr, Pons, StonkFun, pump.fun, Meteora or Jupiter.
