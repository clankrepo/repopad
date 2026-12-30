import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import * as squads from "@sqds/multisig";
import { available, solanaFork } from "../demo/solana.ts";
import { capSol, initialize, raiseFrom } from "../server/launchlab.ts";
import { FileStore } from "../server/store.ts";
import { ownerShare, RESERVE } from "../server/solana.ts";
import { StonkPad } from "../server/stonkfun.ts";

const k = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const pricing = {
  quote: { mint: "So11111111111111111111111111111111111111112" }, raise: { raw: "85000000000" },
  curve: {
    programId: "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", configId: "6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX", curveType: "ConstantCurve",
    migrateType: "cpmm", baseDecimals: 6, supply: "1000000000000000", totalSellA: "793100000000000", cpmmCreatorFeeOn: 0,
  },
  platform: { standard: "4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7" }, allowConfig: { standard: "GvAsQKFETH8YwRWxAYLFUy6L83frgHRsnw1FwC1asmJJ" },
  curveRule: { standard: "9emka7JGUqvjzXvd95KQTPBEdBU6Ds43f238jXhBvUmN" },
};

test("the launch instruction is what Raydium's own library builds", () => {
  const ix = initialize({ payer: k(1).publicKey, creator: k(2).publicKey, mint: k(3).publicKey, name: "Tiny Queue", symbol: "QUEUE", uri: "https://www.clankrepo.xyz/meta/81", raise: 85_000_000_000n });
  // recorded from @raydium-io/raydium-sdk-v2 0.2.89-alpha: initializeWithToken2022, plus the two accounts StonkFun asks for
  assert.equal(ix.data.toString("hex"), "25be7ede2c9aab11060a00000054696e792051756575650500000051554555452100000068747470733a2f2f7777772e636c616e6b7265706f2e78797a2f6d6574612f3831000080c6a47e8d03000078c5fb51d10200001265ca1300000001000000000000000000000000000000000000000000000000000000000000000000000000");
  assert.deepEqual(ix.keys.map((x) => x.pubkey.toBase58() + (x.isSigner ? " s" : "") + (x.isWritable ? " w" : "")), [
    "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w", "9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu",
    "6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX", "4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7", "WLHv2UAZm6z4KyaaELi5pjdbJh6RESMva1Rnn8pJVVh",
    "GddKb88V4kwE8qd7pfWfDLXwH5cWXu4LgnVN9hJXXhX5 w", "GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse s w", "So11111111111111111111111111111111111111112",
    "Eq5XLQezY9pbQfrMkqL5HjtpzMVHnD12HzJp5QRHtdaQ w", "2L9GdTzc99UsCPw7BrP5ZktoaD8zazHvdEwLMwpH8M4Q w", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "11111111111111111111111111111111", "2DPAtwB8L12vrMRExbLuyGnC7n2J5LNoZQSejeQGpwkr",
    "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", "GvAsQKFETH8YwRWxAYLFUy6L83frgHRsnw1FwC1asmJJ", "9emka7JGUqvjzXvd95KQTPBEdBU6Ds43f238jXhBvUmN",
  ]);
});

test("a launch stops if StonkFun's settings move, because it wouldn't pay the coin's owner", () => {
  assert.equal(raiseFrom(pricing), 85_000_000_000n);
  for (const [change, what] of [
    [{ platform: { standard: "x" } }, "platform"], [{ raise: { raw: "0" } }, "raise"], [{ raise: { raw: "1e9" } }, "raise"], [{ raise: {} }, "raise"],
    [{ curve: { ...pricing.curve, supply: "5" } }, "supply"], [{ curve: { ...pricing.curve, cpmmCreatorFeeOn: 1 } }, "curve"], [{ curveRule: {} }, "rule"],
  ] as const) assert.throws(() => raiseFrom({ ...pricing, ...change }), new RegExp(what));
  assert.throws(() => raiseFrom(undefined));
});

test("without an address of its own, the bot asks StonkFun itself for prices", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { asked.push(url); return new Response("", { status: 503 }); });
  const rpc = { getAccountInfo: async () => null } as unknown as Connection;
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), "rc-sol-")), "s.json"));
  const pad = new StonkPad(rpc, k(1), store, { admin: k(2).publicKey, treasury: k(3).publicKey, dailyLimit: 2, api: undefined });
  await assert.rejects(pad.launch({ repoId: 1, accountId: 2, repo: "a/b", name: "b", symbol: "BB", contractURI: "", logo: "", description: "" }), /503/);
  assert.match(asked[0]!, /^https:\/\/stonkfun\.xyz\/api\/public\/v1\/launchlab\/pricing/);
  assert.equal(await store.read("stonkfun:coins"), null, "nothing is recorded for a launch that never started");
});

test("shares are 90 and 10, and lose nothing to rounding", () => {
  assert.equal(ownerShare(1_000_000_000n), 900_000_000n);
  for (const n of [1n, 9n, 11n, 12_345_678_901n]) assert.ok(ownerShare(n) * 10n >= n * 9n && ownerShare(n) <= n);
  assert.equal(capSol(undefined), 0);
});

test("on real Solana programs: launch, earn, withdraw with and without a wait, cancel", { skip: !available && "LiteSVM has no Windows build", timeout: 110_000 }, async (t) => {
  const [programConfig] = squads.getProgramConfigPda({});
  const s = await solanaFork(programConfig);
  t.after(s.stop);
  const api = createServer((_q, r) => r.end(JSON.stringify({ data: pricing })));
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  t.after(() => api.close());
  const bot = Keypair.generate(), admin = Keypair.generate(), treasury = Keypair.generate(), ada = Keypair.generate(), eve = Keypair.generate();
  s.fund(bot.publicKey, 100_000_000); s.fund(admin.publicKey, 100_000_000);
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), "rc-sol-")), "s.json"));
  const make = (wait?: number) => new StonkPad(s.connection, bot, store, { admin: admin.publicKey, treasury: treasury.publicKey, dailyLimit: 2, wait, api: `http://127.0.0.1:${(api.address() as AddressInfo).port}` });
  const pad = make(86_400), fresh = async () => (await make().coins())[0]!; // no 10-second cache
  const have = (x: Keypair) => BigInt(s.get(x.publicKey)?.lamports ?? 0);
  const order = { repoId: 81, accountId: 502, repo: "lin/queue", name: "Tiny Queue", symbol: "QUEUE", contractURI: "https://www.clankrepo.xyz/meta/81", logo: "", description: "" };

  assert.equal(await pad.isLaunched(81), false);
  const before = have(bot), token = await pad.launch(order);
  assert.ok(before - have(bot) < 7_000_000n, `cost ${before - have(bot)}`);
  assert.equal(await pad.isLaunched(81), true);
  assert.equal(s.sent.length, 2);
  assert.equal(await make().launch(order), token, "asking again gives the same coin");
  assert.equal(s.sent.length, 2, "and sends nothing");
  let c = await fresh();
  assert.deepEqual([c.pad, c.repoId, c.accountId, c.token, c.symbol, c.fees], ["stonkfun", "81", "502", token, "QUEUE", "0"]);
  assert.ok(c.cap > 20 && c.cap < 40, `start value ${c.cap} SOL`);
  assert.deepEqual(await pad.today(), { used: 1, limit: 2 });
  assert.equal(await pad.launchesInLastDay(502), 1);
  assert.equal(await pad.launchesInLastDay(1), 0);
  assert.ok(s.sent[1]!.logs.some((l) => l.includes("clankrepo repo=81 owner=502")), "the owner is on record on Solana too");

  // wallets
  for (const bad of ["", "0x123", token, "11111111111111111111111111111111", squads.getVaultPda({ multisigPda: programConfig, index: 0 })[0].toBase58()]) {
    assert.equal(await pad.walletAddress(bad), null, bad);
  }
  assert.equal(await pad.walletAddress(ada.publicKey.toBase58()), ada.publicKey.toBase58());

  // fees arrive as plain SOL
  const row = JSON.parse((await store.read("stonkfun:coins"))!)[81];
  const multisigPda = new PublicKey(row.multisig), [vault] = squads.getVaultPda({ multisigPda, index: 0 });
  assert.equal(BigInt(s.get(vault)!.lamports), RESERVE);
  s.fund(vault, 5_000_000);
  await assert.rejects(pad.pay("81"), /nothing/, "no address yet");
  await pad.requestPayout(502, ada.publicKey.toBase58());
  assert.equal((await pad.payoutOf(502)).current, ada.publicKey.toBase58());
  await assert.rejects(pad.pay("81"), /nothing/, "too little");
  s.fund(vault, 995_000_000);
  assert.equal((await fresh()).fees, "900000000");
  await pad.pay("81");
  await assert.rejects(pad.pay("81"), /nothing/, "one at a time");
  s.fund(vault, 100_000_000);
  c = await fresh();
  assert.equal(c.fees, "90000000", "new fees don't mix with the withdrawal");
  assert.deepEqual([c.waiting!.amount, c.waiting!.to], ["900000000", ada.publicKey.toBase58()]);

  // nobody can hurry it, the bot included
  const { instruction } = await squads.instructions.vaultTransactionExecute({ connection: s.connection, multisigPda, transactionIndex: 1n, member: bot.publicKey });
  const send = (pad as any).send.bind(pad);
  s.skip(86_300);
  await pad.settle();
  assert.equal(have(ada), 0n);
  await assert.rejects(send([instruction], [], 200_000), /refused/);
  // a changed address waits, and doesn't touch what's on its way
  await pad.requestPayout(502, eve.publicKey.toBase58());
  assert.deepEqual([(await pad.payoutOf(502)).current, (await pad.payoutOf(502)).pending], [ada.publicKey.toBase58(), eve.publicKey.toBase58()]);
  s.skip(200);
  await pad.settle();
  assert.deepEqual([have(ada), have(treasury), have(eve)], [900_000_000n, 100_000_000n, 0n]);
  assert.equal(BigInt(s.get(vault)!.lamports), RESERVE + 100_000_000n);
  assert.equal((await fresh()).waiting, undefined);

  // the admin can cancel, and the money stays
  await pad.pay("81");
  s.fund(bot.publicKey, 1);
  await send([squads.instructions.proposalCancelV2({ multisigPda, transactionIndex: 2n, member: admin.publicKey })], [admin], 200_000);
  assert.equal((await fresh()).waiting, undefined);
  s.skip(86_500);
  await pad.settle();
  assert.equal(have(ada), 900_000_000n);
  assert.equal((await fresh()).fees, "90000000");
  await pad.pay("81");
  s.skip(86_500);
  await pad.settle();
  assert.equal(have(ada), 990_000_000n, "and can be collected again");
  s.skip(2 * 86_400);
  assert.equal((await pad.payoutOf(502)).current, eve.publicKey.toBase58(), "the change took effect after 3 days");

  // the admin takes the wait away: what was on its way can go, and collecting then pays at once
  s.fund(vault, 100_000_000);
  await pad.pay("81");
  await send([squads.instructions.multisigSetTimeLock({ multisigPda, configAuthority: admin.publicKey, timeLock: 0 })], [admin], 200_000);
  s.skip(60);
  await pad.settle();
  assert.equal(have(eve), 90_000_000n);
  for (const n of [2n, 3n]) {
    s.fund(vault, 100_000_000);
    const had = have(bot);
    await pad.pay("81");
    assert.equal(have(eve), n * 90_000_000n);
    assert.ok(had - have(bot) < 100_000n, "the bot gets its deposit back");
    assert.deepEqual([(await fresh()).waiting, (await fresh()).fees], [undefined, "0"]);
  }
  // if sending fails, the next round finishes it
  s.fund(vault, 100_000_000);
  const finish = (pad as any).finish;
  (pad as any).finish = async () => { throw new Error("a node is down"); };
  await pad.pay("81");
  (pad as any).finish = finish;
  assert.equal((await fresh()).waiting!.amount, "90000000");
  s.skip(60);
  await pad.settle();
  assert.equal(have(eve), 360_000_000n);

  // new coins start without a wait
  await make().launch({ ...order, repoId: 82 });
  const second = new PublicKey(JSON.parse((await store.read("stonkfun:coins"))!)[82].multisig);
  assert.equal((await squads.accounts.Multisig.fromAccountAddress(s.connection, second)).timeLock, 0);
});
