# Security and trust

Who can do what, on every network. Back to the [README](../README.md). Not independently audited.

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
