# Repopad

[![$REPO on Repopad](https://www.repopad.dev/badge/1515626639/pons.svg)](https://www.repopad.dev/#/coin/1515626639/pons)

A repo owner posts one GitHub comment, and the bot launches the repo's coin on Clanker v5 or Bankr (Base), Pons
(Robinhood Chain), StonkFun, pump.fun or our own launchpad (all three on Solana):

    @Repopad launch FASTDB
    @Repopad launch PXLINT Pixel Lint
    @Repopad launch PXLINT Pixel Lint on bankr
    @Repopad launch PXLINT Pixel Lint on pons
    @Repopad launch PXLINT Pixel Lint on stonkfun
    @Repopad launch PXLINT Pixel Lint on pump
    @Repopad launch PXLINT Pixel Lint on repopad

After launching, on the same repo:

    @Repopad split @ann 20% @ben 10%    # share new fees with people (coins on Solana)
    @Repopad bounty 0.5 SOL             # on an issue: pay whoever fixes it (coins on Solana)
    @Repopad stats                      # anyone can ask for the price, market cap and fees

No wallet is needed to launch. Fees wait on-chain under the owner's GitHub account until they sign in and add an address.

Repopad was first called ClankRepo. The contracts and the on-chain notes keep that name, and
https://www.clankrepo.xyz forwards here. Keep that domain: coins launched before 2027 read their name and picture from it.

**Status:** live on Base at https://www.repopad.dev since 2026-12-28. Pons went
live on 2026-12-30. StonkFun went live on 2026-12-30
with a test coin, and its first fees were collected the same day. Bankr went live on 2026-12-30 too.
pump.fun went live on 2026-12-30 as well. Our own launchpad opened on 2026-12-31. Not independently audited.

## Run it

Needs Node 24+ and Foundry.

    npm install
    (cd contracts && forge build)
    npm run demo          # forks of both chains + pretend GitHub, at http://localhost:8787

### With real GitHub comments

Coins still launch only on local forks, the bot acts in one repo, and its replies say they are a test:

    TEST_REPO=owner/name npm run live-test      # needs GITHUB_BOT_TOKEN in .env

## Tests

    npm run typecheck && npm test
    # the Solana tests run copies of the real programs in LiteSVM, which has no Windows build: GitHub runs it on each push
    npm run test:e2e      # comment → launch → trade → sign in → wait → collect, on forks of both chains
    cd contracts && forge test                                   # fork test is skipped without an RPC
    BASE_RPC_URL=https://mainnet.base.org forge test --match-contract ClankRepoFork -vv
    PONS_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-contract PonsRepoFork -vv

## Rules

- Public, original, non-empty repos of any age, owned by a person. Organization repos aren't supported yet.
- The command can be a comment or an issue's own text, written by the repo's owner. Edited text is refused, because anyone with write access can edit it.
- The Repopad account can launch from its own repos too. The bot checks those directly, because GitHub never notifies an account about its own words.
- One coin per repo across all launchpads, keyed by GitHub's permanent repo id. The bot enforces this, because the launchpads can't see each other. The name and ticker can't be changed.
- A picture attached after the command (PNG, JPG, GIF or WebP, up to 2 MB and 4096 pixels a side) becomes the logo. The bot stores a copy. Without one, the owner's GitHub picture is used.
- The owner can add a description (up to 200 characters) and links on their own lines under the command:

      @Repopad launch FASTDB Fast DB on stonkfun
      description: A key-value store that fits in one file
      website: https://fastdb.dev
      x: @fastdb
      telegram: @fastdbchat

  Without them, the repo's GitHub description and address are used. Nobody checks these links. On Pons they go in the description, because
  its page always links to the repo. If one can't be read, the bot says so and launches nothing.
- The day's launches are shared: all launchpads together get no more than the highest single daily limit.
- 2% trade fee on Clanker and Pons. On Clanker, after its cut: 70% repo owner, 20% holders with at least 0.1% of supply, 10% treasury. On Pons, after its cut (0.3% of each trade): 90% repo owner, 10% treasury. Pons has no way to split a share off to holders.
- On Bankr a trade costs 2%. Bankr keeps 30% of that, and the rest goes 90% to the repo owner, 10% to the treasury. Buys start at 40% and fall to 2% in 30 seconds, and no wallet can hold more than 2% of the supply for the first 24 hours.
- On StonkFun a trade costs 1.25%, and StonkFun passes 0.5% of the trade on to the coin's creator: 90% repo owner, 10% treasury.
- On pump.fun a trade costs 1.25% at launch, and 0.3% of the trade goes to the coin's creator. After a coin moves to PumpSwap the creator's part is 0.05% to 0.95%, by market value. It goes 90% to the repo owner, 10% to the treasury. pump.fun sets these rates.
- On our own launchpad a trade costs 1.25%, always. Meteora keeps a fifth of that, and the rest goes 90% to the repo owner (0.9% of the trade), 10% to the treasury. A coin starts at a value of 30 SOL. When buyers have put in about 87 SOL it moves to a normal Meteora pool, where that money is locked for good and earns the same fee.
- **Shares:** whole percentages of the owner's 90%, for up to 10 people, from fees earned after the command. `split off` stops it.
  Shares belong to GitHub account ids, so a renamed account keeps its money. Only the account that launched the coin can set them.
- **Bounties** are set aside at once from fees the owner could collect, at least 0.01 SOL. The author of the merged pull request that closed the
  issue gets it, so anyone who can merge decides who is paid. It goes back to the owner if the author is the owner, a bot or a deleted
  account, or if the issue can't be seen for 7 days. The owner can take it back with `bounty cancel` until it's won.
- `stats` answers once every 10 minutes per repo. README badges are at `/badge/<repo id>/<launchpad>.svg`.
- Each network has its own payout address, because a smart wallet on one may not exist on the other.
- Fees belong to the account that owned the repo at launch, even if the repo is transferred later.

## Who is trusted

| Who | Can | Can't |
|---|---|---|
| Bot key (server) | Launch coins up to the daily limit; ask for a payout address | Make an address active in under 1 day (first) or 3 days (change); move fees anywhere else |
| Pad owner (admin) | Replace the bot, set the daily limit, cancel an address that is still waiting. **By making itself the bot, it could also claim fees for an account that has no wallet yet, after 1 day, or start a 3-day change on one that does** | Skip those delays, change the treasury, or change a coin |
| Current payout wallet | Cancel a waiting address, or hand over to another wallet at once | |
| Pons's owner (2 of 3 signers) | **Redirect any Pons coin's future and unswept creator fees to another wallet**, from 1 hour after launch. Its operator decides when fees are paid out | Take fees already credited to a coin's vault |
| Bankr | Pause new launches, and change its cut for later coins | Change a launched coin's fees or who receives them |
| StonkFun | **Decides whether and when creator fees are paid.** It collects them and sends them on; no contract makes it | Take SOL that has reached a coin's vault |
| pump.fun | **Hand a coin, and its future fees, to a new creator** (it calls this a community takeover), and change the fee rates | Take SOL that has reached a coin's vault |
| Meteora | Upgrade the program our own launchpad runs on, which holds the money in its curves and pools | Change the settings of our launchpad, or take SOL that has reached a coin's vault |
| Clanker's owner | Withdraw from its own holder-reward contracts | Reach the 70% held for the repo owner through those contracts |

The contract doesn't check GitHub itself. A stolen bot key could launch fake coins until it is replaced, and could take
fees if nobody cancels its address during the delay, so `PayoutRequested` events need watching.

So whoever holds the admin key is trusted too. Before real money, put it behind a multisig or hardware wallet.

Launches are limited to 3 a day per GitHub account by the bot, and to a daily total by the contract.

## Bankr, on Base

Repopad runs its own launchpad on [Bankr's contracts](https://docs.bankr.bot/token-launching/launch-sdk/overview).

- `BankrRepoPad` launches every coin and holds its creator fees in a vault per repo, like the other two contracts. The bot builds
  the launch with Bankr's SDK, and the contract then checks on Bankr's ledger that the vault is the coin's only creator, or undoes it.
- Bankr pays Repopad's 10% straight to the treasury's balance on its ledger, where anyone can trigger the payout.
- **An account's first payout address works at once**, so a stolen bot key could take the fees of accounts that haven't set one. The
  admin can add a wait of up to 7 days with `setFirstPayoutDelay`. Replacing an address always takes 3 days.
- The launchpad only takes launches signed by the bot. Its operator, the admin, can change the terms of later coins only.

## StonkFun, pump.fun and our own launchpad, on Solana

There is no contract of ours on Solana, so this part leans on the server more than the others.

- For StonkFun, the bot builds the launch itself, as https://stonkfun.xyz/developers describes, and stops if StonkFun's published settings
  differ from what it builds: StonkFun ignores such coins and never pays their creators.
- For pump.fun it builds an ordinary coin that trades against SOL. Creator fees wait in pump.fun's accounts until the owner collects.
  The bot then moves them into the coin's vault and pays them out from there. A test checks both against pump.fun's own library.
- Our own launchpad (`server/meteora.ts`) is a settings account on [Meteora's bonding curve program](https://docs.meteora.ag/core-products/dbc/what-is-dbc.md),
  made once by `scripts/launchpad-config.ts`. Nobody can change it, us included. Anyone could start a coin with the same settings, so only coins the
  bot launched count as ours. Only a coin's vault can fetch its fees, so the bot starts that through the vault when the owner collects.
  A vault that has been given a wait can't do this, so its fees stay with Meteora until the wait is removed.
  Meteora moves sold-out coins to their pool by itself. A test checks the instructions against Meteora's own libraries.
- Each coin has its own [Squads](https://squads.so) vault, which is the coin's creator, so fees land there and not in the bot's wallet.
- Collecting sends the SOL at once. The admin can give a vault a wait in Squads (`multisigSetTimeLock`); the bot then sends each
  withdrawal when it's over. `node scripts/solana-admin.ts` lists those, and the admin can cancel one.
- The first payout address works at once. A new one starts after 3 days.
- Which GitHub account owns a coin, and its payout address, are kept in Redis, and so is the book of shares and bounties (`server/book.ts`). Losing it would turn unpaid shares and bounties back into the owner's fees. Each launch also writes the repo and account
  ids on Solana, so ownership can be rebuilt.
- **The bot key can withdraw to any address, at once**, so a stolen one can empty every Solana vault before anyone can act.
  The admin key can replace the bot or add a wait. The Telegram alerts don't cover Solana yet.
- The daily limit, one coin per repo, the 90/10 split, shares and bounties are the server's rules here, not a contract's.

## Telegram alerts

`npm run watch` messages you when a payout wallet is requested or cancelled, and when the bot, daily limit or admin
changes. It also says hello once a day, and warns you if it can't read Base. It needs no wallet key. Run it on a
different machine from the bot, so that breaking into one doesn't silence the other.

1. In Telegram, message @BotFather, send `/newbot`, and put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Open your new bot, press Start, then run `npm run telegram-setup` and add the `TELEGRAM_CHAT_ID` it prints.
3. Run `npm run telegram-setup` again to get a test message.
4. Set `PAD_ADDRESS`, `START_BLOCK` (the deployment block) and `BASE_RPC_URL`, then run `npm run watch`. For Pons too, also set `PONS_PAD_ADDRESS`,
   `PONS_START_BLOCK` and `PONS_RPC_URL`. For Bankr too, `BANKR_PAD_ADDRESS` and `BANKR_START_BLOCK`.

## Hosting

The bot and the site run either as one long-running server (`npm start`) or on Vercel. Both use the same settings:

| Setting | What it is |
|---|---|
| `SITE_URL` | Public address: `https://www.repopad.dev`. It must match exactly, or sign-in and collecting are refused |
| `PAD_ADDRESS`, `BASE_RPC_URL` | The deployed contract, and one or more Base RPCs separated by commas: if one fails, the next is used |
| `BANKR_PAD_ADDRESS`, `BANKR_LAUNCHPAD_ID` | Optional: the Bankr contract, and the number `scripts/bankr-setup.ts` printed. Setting the address switches Bankr on. It uses `BASE_RPC_URL` and the same bot wallet as Clanker. A launch uses about 7.9 million gas |
| `PONS_PAD_ADDRESS`, `PONS_RPC_URL` | Optional: the Pons contract, and one or more Robinhood Chain RPCs. Setting the address switches Pons on |
| `SOLANA_BOT_KEY` | Optional: the bot's Solana key file, as its list of 64 numbers. Setting it switches StonkFun and pump.fun on. Each launch costs about 0.006 SOL, and the bot refuses above 0.02. Don't change it without moving the vaults to the new key |
| `SOLANA_ADMIN`, `SOLANA_TREASURY`, `SOLANA_RPC_URL` | Needed with it: the admin's and treasury's Solana addresses, and one or more Solana RPCs |
| `LAUNCHPAD_CONFIG` | Optional: the address `scripts/launchpad-config.ts` printed, `E9YhiLHBZKqQKpsZTusSPdXK3v8hYS5665tNSfXQTn9o` on mainnet. Setting it switches our own launchpad on. Coins remember the one they started with, so it can be replaced |
| `SOLANA_DAILY_LIMIT` | Launches a day on each Solana launchpad, 2 if not set. 0 pauses launches and still lets owners collect |
| `BOT_PRIVATE_KEY` | The bot wallet. Never the admin wallet. It needs ETH on Base for gas and, for Pons, on Robinhood Chain: each launch costs 0.0005 ETH plus gas, and the bot refuses if Pons raises that above 0.001 |
| `BOT_HANDLE`, `GITHUB_BOT_TOKEN` | The bot's GitHub name, and a classic token with `notifications` and `public_repo` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app, with callback `SITE_URL/auth/callback` |
| `SESSION_SECRET` | 32 or more random characters |
| `REDIS_REST_URL`, `REDIS_REST_TOKEN` | Upstash Redis. Vercel's Upstash integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` instead, which work too. Required on Vercel, optional for `npm start` |
| `CRON_SECRET` | 32 or more random characters. Vercel only |
| `HIDDEN_COINS` | Optional: repo ids, separated by commas, left out of the feed. Write `pumpfun:<repo id>` to leave out only that launchpad's coin. Their own pages and fees still work. Redeploy after changing it |
| `SET_ASIDE` | Optional: coins launched by mistake, as `clanker:<repo id>`, separated by commas. The feed and the one-coin rule ignore them, so the repo can launch once more on another launchpad. Their fees can still be collected. Redeploy after changing it |
| `EXTRA_LAUNCH` | Optional: `stonkfun:<repo id>`, separated by commas: repos that may launch there once although they have a coin elsewhere, or their owner has used up the day's 3 launches. `bankr:` and the others work too. Redeploy after changing it |
| `HIDDEN_LOGOS` | Optional: repo ids, separated by commas, whose logo must not be shown. Redeploy after changing it |
| `TEST_REPO` | Optional: act in this one repo only, and mark replies as tests |

`npm start` also takes `PORT`, `HOST`, `POLL_MS` and `STATE_FILE`. Without Redis, run one copy only.

### Vercel

    npm run test:vercel               # builds .vercel/output and tests that exact bundle
    vercel deploy --prebuilt --prod   # uploads the bundle only, not the source or .env

Vercel calls `/api/cron` once a minute, which needs a paid plan. Locks in Redis keep runs from overlapping and keep the
bot and the site from using the wallet at the same moment. Run the Telegram alerts somewhere else.

## Deployed

ClankRepoPad on Base: `0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce`, from block 76519713. Limit at deployment: 2 launches
per UTC day for everyone together. The admin changes it with `setDailyLimit`.

PonsRepoPad on Robinhood Chain: `0xEB866069b9bF764a62e6a6d0E5c37020Cfc579Ce`, from block 149704451. It has the same address as
the Base contract, because the same wallet deployed both as its first transaction. Same limit at deployment. Deployed with:

    cd contracts
    PAD_OWNER=… PAD_BOT=… PAD_TREASURY=… DAILY_LIMIT=2 forge script script/DeployPons.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com

Repopad's 10% on Pons is collected in two steps that anyone can run: `collect(repoId)`, then `payTreasury()`.

BankrRepoPad on Base: `0xeAe166Ab4A15D47695709358dC2AFE13e4aF6A4e`, from block 77394759, with Repopad's Bankr launchpad, number 34.
Deployed and registered with:

    cd contracts
    PAD_OWNER=… PAD_BOT=… DAILY_LIMIT=1000 FIRST_PAYOUT_DELAY=0 forge script script/DeployBankr.s.sol --rpc-url https://mainnet.base.org
    cd ..
    PAD_KEY=… TREASURY=… PAD_BOT=… BASE_RPC_URL=… node scripts/bankr-setup.ts   # spends Bankr's 0.01 ETH bond
