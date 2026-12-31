# Hosting and deployment

For whoever runs the bot and the site. Back to the [README](../README.md).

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

### The first domain

https://www.clankrepo.xyz forwards to the site. Keep that domain: coins launched before 2027 read their name and picture from it.

## Telegram alerts

`npm run watch` messages you when a payout wallet is requested or cancelled, and when the bot, daily limit or admin
changes. It also says hello once a day, and warns you if it can't read Base. It needs no wallet key. Run it on a
different machine from the bot, so that breaking into one doesn't silence the other.

1. In Telegram, message @BotFather, send `/newbot`, and put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Open your new bot, press Start, then run `npm run telegram-setup` and add the `TELEGRAM_CHAT_ID` it prints.
3. Run `npm run telegram-setup` again to get a test message.
4. Set `PAD_ADDRESS`, `START_BLOCK` (the deployment block) and `BASE_RPC_URL`, then run `npm run watch`. For Pons too, also set `PONS_PAD_ADDRESS`,
   `PONS_START_BLOCK` and `PONS_RPC_URL`. For Bankr too, `BANKR_PAD_ADDRESS` and `BANKR_START_BLOCK`.

## Test with real GitHub comments

Coins still launch only on local forks, the bot acts in one repo, and its replies say they are a test:

    TEST_REPO=owner/name npm run live-test      # needs GITHUB_BOT_TOKEN in .env

## Deployed contracts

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
