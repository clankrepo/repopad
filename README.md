# ClankRepo

A repo owner posts one GitHub comment, and the bot launches the repo's coin on Clanker v5 (Base):

    @ClankRepo launch FASTDB
    @ClankRepo launch PXLINT Pixel Lint

No wallet is needed to launch. Fees wait on-chain under the owner's GitHub account until they sign in and add an address.

**Status:** prototype. The bot has been tested with real GitHub issues and comments, but coins have only launched on a local copy of Base. Not deployed, and not independently audited.

## Run it

Needs Node 24+ and Foundry.

    npm install
    (cd contracts && forge build)
    npm run demo          # Base fork + pretend GitHub, at http://localhost:8787

### With real GitHub comments

Coins still launch only on the local fork, the bot acts in one repo, and its replies say they are a test:

    TEST_REPO=owner/name npm run live-test      # needs GITHUB_BOT_TOKEN in .env

## Tests

    npm run typecheck && npm test
    npm run test:e2e      # comment → launch → trade → sign in → wait → collect, on a Base fork
    cd contracts && forge test                                   # fork test is skipped without an RPC
    BASE_RPC_URL=https://base-rpc.publicnode.com forge test --match-contract Fork -vv

## Rules

- Public, original, non-empty repos at least 30 days old, owned by a person. Organization repos aren't supported yet.
- The command can be a comment or an issue's own text, written by the repo's owner. Edited text is refused, because anyone with write access can edit it.
- One coin per repo, keyed by GitHub's permanent repo id. The name and ticker can't be changed.
- 2% trade fee. After Clanker's cut: 70% repo owner, 20% holders with at least 0.1% of supply, 10% treasury.
- Fees belong to the account that owned the repo at launch, even if the repo is transferred later.

## Who is trusted

| Who | Can | Can't |
|---|---|---|
| Bot key (server) | Launch coins up to the daily limit; ask for a payout address | Make an address active in under 1 day (first) or 3 days (change); move fees anywhere else |
| Pad owner (admin) | Replace the bot, set the daily limit, cancel an address that is still waiting. **By making itself the bot, it could also claim fees for an account that has no wallet yet, after 1 day, or start a 3-day change on one that does** | Skip those delays, change the treasury, or change a coin |
| Current payout wallet | Cancel a waiting address, or hand over to another wallet at once | |
| Clanker's owner | Withdraw from its own holder-reward contracts | Reach the 70% held for the repo owner through those contracts |

The contract doesn't check GitHub itself. A stolen bot key could launch fake coins until it is replaced, and could take
fees if nobody cancels its address during the delay, so `PayoutRequested` events need watching.

So whoever holds the admin key is trusted too. Before real money, put it behind a multisig or hardware wallet.

Launches are limited to 3 a day per GitHub account by the bot, and to a daily total by the contract.

## Telegram alerts

`npm run watch` messages you when a payout wallet is requested or cancelled, and when the bot, daily limit or admin
changes. It also says hello once a day, and warns you if it can't read Base. It needs no wallet key. Run it on a
different machine from the bot, so that breaking into one doesn't silence the other.

1. In Telegram, message @BotFather, send `/newbot`, and put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Open your new bot, press Start, then run `npm run telegram-setup` and add the `TELEGRAM_CHAT_ID` it prints.
3. Run `npm run telegram-setup` again to get a test message.
4. Set `PAD_ADDRESS`, `START_BLOCK` (the deployment block) and `BASE_RPC_URL`, then run `npm run watch`.

## Settings for a real run (`npm start`)

`PAD_ADDRESS BOT_PRIVATE_KEY BASE_RPC_URL SITE_URL SESSION_SECRET BOT_HANDLE GITHUB_BOT_TOKEN GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET`,
optionally `PORT HOST POLL_MS STATE_FILE`. Run one instance only: it holds the bot's queue and state file.
