# Launch rules and fees

Back to the [README](../README.md).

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
- On our own launchpad a trade costs 1.25%, always. Meteora keeps a fifth of that, and the rest goes 90% to the repo owner (0.9% of the trade), 10% to the treasury. A coin starts at a value of 30 SOL. When buyers have put in about 87 SOL it moves to a normal Meteora pool, where that money is locked for good and earns the same fee.
- 2% trade fee on Clanker and Pons. On Clanker, after its cut: 70% repo owner, 20% holders with at least 0.1% of supply, 10% treasury. On Pons, after its cut (0.3% of each trade): 90% repo owner, 10% treasury. Pons has no way to split a share off to holders.
- On Bankr a trade costs 2%. Bankr keeps 30% of that, and the rest goes 90% to the repo owner, 10% to the treasury. Buys start at 40% and fall to 2% in 30 seconds, and no wallet can hold more than 2% of the supply for the first 24 hours.
- On StonkFun a trade costs 1.25%, and StonkFun passes 0.5% of the trade on to the coin's creator: 90% repo owner, 10% treasury.
- On pump.fun a trade costs 1.25% at launch, and 0.3% of the trade goes to the coin's creator. After a coin moves to PumpSwap the creator's part is 0.05% to 0.95%, by market value. It goes 90% to the repo owner, 10% to the treasury. pump.fun sets these rates.
- **Shares:** whole percentages of the owner's 90%, for up to 10 people, from fees earned after the command. `split off` stops it.
  Shares belong to GitHub account ids, so a renamed account keeps its money. Only the account that launched the coin can set them.
- **Bounties** are set aside at once from fees the owner could collect, at least 0.01 SOL. The author of the merged pull request that closed the
  issue gets it, so anyone who can merge decides who is paid. It goes back to the owner if the author is the owner, a bot or a deleted
  account, or if the issue can't be seen for 7 days. The owner can take it back with `bounty cancel` until it's won.
- `stats` answers once every 10 minutes per repo. README badges are at `/badge/<repo id>/<launchpad>.svg`.
- Each launchpad has its own payout address, because a smart wallet on one network may not exist on another.
- Fees belong to the account that owned the repo at launch, even if the repo is transferred later.
