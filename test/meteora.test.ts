import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import * as squads from "@sqds/multisig";
import { available, solanaFork } from "../demo/solana.ts";
import {
  ataOf, AUTHORITY, claimCurve, claimPool, create, createConfig, DAMM, DAMM_AUTHORITY, DAMM_CONFIG, DAMM_EVENTS, dammPoolOf, dammVaultOf, DBC, EVENTS, nftAccountOf, OwnPad, poolOf, positionOf,
  prepare, SOL, state, TOKEN, TOKEN_2022, vaultOf,
} from "../server/meteora.ts";
import { RESERVE } from "../server/solana.ts";
import { FileStore } from "../server/store.ts";

const k = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const show = (ix: TransactionInstruction) => ({ p: ix.programId.toBase58(), d: ix.data.toString("hex"), k: ix.keys.map((x) => x.pubkey.toBase58() + (x.isSigner ? " s" : "") + (x.isWritable ? " w" : "")) });
// recorded from @meteora-ag/dynamic-bonding-curve-sdk 3.0.2 and cp-amm-sdk 2.0.2. The settings come from its buildCurveWithMarketCap, from 30 to 410 SOL
const THEIRS = [
{"p":"dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN","d":"09ca18cb8fd4fc5120bcbe00000000000000000000000000000000000000000000000000000101010600000064c7d60b5314000000c50471ca98f4660100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006010080c6a47e8d03000080c6a47e8d03006401000000007d00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000e60f9a74bb002f050000000000000000d424bbe9afba67cf9a9ee1f15f05000000","k":["EdmxWPmx2WH6WgFfTdu9xfkYf3k1g5wD1zccTVySEEh1 s w","8SFqwqnq4whPhs8icwHA2hQg3hUoN1qrCLK1SBx3WKwe","8SFqwqnq4whPhs8icwHA2hQg3hUoN1qrCLK1SBx3WKwe","So11111111111111111111111111111111111111112","AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w","11111111111111111111111111111111","8Ks12pbrD6PXxfty1hVQiE9sc289zgU1zHkvXhrSdriF","dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"]},
{"p":"dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN","d":"a976334e916edc9b0a00000054696e792051756575650500000051554555452100000068747470733a2f2f7777772e636c616e6b7265706f2e78797a2f6d6574612f3831","k":["EdmxWPmx2WH6WgFfTdu9xfkYf3k1g5wD1zccTVySEEh1","FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM","AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s","GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse s w","So11111111111111111111111111111111111111112","8ToLfG2KRiFKo5c9f1ei5NH93TiTa9Nw82NynQjhme3R w","EuhMM2TwypErY51EsLefiYZfeMpcH7N7PFnBXPVvCgKC w","DBkWJ6Ggi6Gf85yM9P8h2F5T7TdCVRR89onBe2cx4NpK w","AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w","TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","11111111111111111111111111111111","8Ks12pbrD6PXxfty1hVQiE9sc289zgU1zHkvXhrSdriF","dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"]},
{"p":"dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN","d":"1407a9213a93a621","k":["8ToLfG2KRiFKo5c9f1ei5NH93TiTa9Nw82NynQjhme3R w","EdmxWPmx2WH6WgFfTdu9xfkYf3k1g5wD1zccTVySEEh1","AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s","9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu","8Ks12pbrD6PXxfty1hVQiE9sc289zgU1zHkvXhrSdriF","dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"]},
{"p":"dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN","d":"52dcfabd03556b2dffffffffffffffffffffffffffffffff","k":["FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM","8ToLfG2KRiFKo5c9f1ei5NH93TiTa9Nw82NynQjhme3R w","EdcPfxVH7cGndo9R4aUo9Zt6be3XrjHVJHzoeCEQmeR5 w","HAVBuXWTeBuLPzkPrDYhmc4CkFB7xCRLLhEeBHpccn5W w","EuhMM2TwypErY51EsLefiYZfeMpcH7N7PFnBXPVvCgKC w","DBkWJ6Ggi6Gf85yM9P8h2F5T7TdCVRR89onBe2cx4NpK w","GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse","So11111111111111111111111111111111111111112","9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu s","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","8Ks12pbrD6PXxfty1hVQiE9sc289zgU1zHkvXhrSdriF","dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"]},
{"p":"cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG","d":"b4269a118521a2d3","k":["HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC","BoWm7fsa7cb224Kh6U78wDr282oU3oGvLMGodsEJQBVk","C3QNx7GCeXVmgEbMX4NivNYsGUqrYHq17Nd4ncVLg9hv w","EdcPfxVH7cGndo9R4aUo9Zt6be3XrjHVJHzoeCEQmeR5 w","HAVBuXWTeBuLPzkPrDYhmc4CkFB7xCRLLhEeBHpccn5W w","FVvcadHSLt6jAQQ4gsj3CUGfLTmqL9Vw73WkJ52sNfFq w","5PvSZSWfJEJAL8WTDcKXWqrySm1i2ZLkZCtEw5WvJQmC w","GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse","So11111111111111111111111111111111111111112","G998XBYYaGYGrUX4Jc42DZmQTupLDw9Q29pUmW29E9ia","9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu s","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb","TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet","cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG"]}
];

test("our launchpad's instructions are what Meteora's own libraries build", () => {
  const [payer, vault, mint, config, treasury, nft] = [1, 2, 3, 4, 5, 6].map((n) => k(n).publicKey) as [PublicKey, PublicKey, PublicKey, PublicKey, PublicKey, PublicKey];
  assert.deepEqual([
    createConfig({ payer, config, treasury }), ...create({ payer, creator: vault, config, mint, name: "Tiny Queue", symbol: "QUEUE", uri: "https://www.clankrepo.xyz/meta/81" }),
    claimCurve({ vault, mint, config }), claimPool({ vault, mint, nft }),
  ].map(show), THEIRS);
});

test("reads what a coin of ours has earned, before and after it moves", () => {
  const me = k(2).publicKey, le = (b: Buffer, at: number, n: bigint, bytes = 8) => { for (let i = 0; i < bytes; i++) b[at + i] = Number((n >> BigInt(8 * i)) & 255n); };
  const has = (owner: PublicKey, data: Buffer) => ({ lamports: 1, data, executable: false, owner });
  const curve = (creator: PublicKey, moved = 0) => { const b = Buffer.alloc(424); creator.toBuffer().copy(b, 104); le(b, 280, 101_036_978_731_025_605n, 16); le(b, 360, 7n); b[305] = moved; return has(DBC, b); };
  const pool = (count: bigint) => { const b = Buffer.alloc(1112); le(b, 456, 373_518_099_210_178_534n, 16); le(b, 520, count, 32); return has(DAMM, b); };
  const position = (seen: bigint) => { const b = Buffer.alloc(408); le(b, 104, seen, 32); le(b, 144, 5n); le(b, 184, 1n << 100n, 16); return has(DAMM, b); };
  assert.deepEqual(state([], me), { moved: false, onCurve: 0n, inPool: 0n, cap: 0 });
  const early = state([curve(me), null], me);
  assert.deepEqual([early.moved, early.onCurve, early.inPool, Math.round(early.cap)], [false, 7n, 0n, 30]);
  assert.equal(state([curve(k(9).publicKey), null], me).onCurve, 0n, "someone else's");
  assert.equal(state([{ ...curve(me), owner: k(9).publicKey }, null], me).cap, 0, "not Meteora's account");
  const late = state([curve(me, 1), pool(3n << 28n), position(1n << 28n)], me);
  assert.deepEqual([late.moved, late.onCurve, late.inPool, Math.round(late.cap)], [true, 7n, 7n, 410]);
  assert.equal(state([curve(me, 1), pool(1n << 28n), position((1n << 256n) - (1n << 28n))], me).inPool, 7n, "the count starts again from 0 after its highest number");
});

test("on real Solana programs: launch on our own launchpad, trade, collect, sell out, move, collect again", { skip: !available && "LiteSVM has no Windows build", timeout: 110_000 }, async (t) => {
  const s = await solanaFork(squads.getProgramConfigPda({})[0]);
  t.after(s.stop);
  const bot = Keypair.generate(), admin = Keypair.generate(), treasury = Keypair.generate(), ada = Keypair.generate(), config = Keypair.generate(), buyer = Keypair.generate();
  s.fund(bot.publicKey, 200_000_000); s.fund(buyer.publicKey, 200_000_000_000); s.fund(admin.publicKey, 100_000_000);
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), "rc-own-")), "s.json"));
  const make = () => new OwnPad(s.connection, bot, store, { admin: admin.publicKey, treasury: treasury.publicKey, dailyLimit: 2, config: config.publicKey });
  const pad = make(), fresh = async () => (await make().coins())[0]!, send = (pad as any).send.bind(pad);
  const have = (x: { publicKey: PublicKey }) => BigInt(s.get(x.publicKey)?.lamports ?? 0);

  await send([createConfig({ payer: bot.publicKey, config: config.publicKey, treasury: treasury.publicKey })], [config], 100_000);
  const before = have(bot), token = await pad.launch({ repoId: 81, accountId: 502, repo: "lin/queue", name: "Tiny Queue", symbol: "QUEUE", contractURI: "https://www.clankrepo.xyz/meta/81", logo: "", description: "" });
  t.diagnostic(`a launch costs ${before - have(bot)} lamports`);
  assert.ok(before - have(bot) < 20_000_000n);
  let c = await fresh();
  assert.deepEqual([c.pad, c.token, c.symbol, c.fees, Math.round(c.cap)], ["clankrepo", token, "QUEUE", "0", 30]);
  const row = async () => JSON.parse((await store.read("clankrepo:coins"))!)[81];
  const mint = new PublicKey(token), [vault] = squads.getVaultPda({ multisigPda: new PublicKey((await row()).multisig), index: 0 }), pool = poolOf(config.publicKey, mint);
  assert.ok(s.get(pool)!.data.subarray(104, 136).equals(vault.toBuffer()), "the coin's vault is its creator");
  assert.equal(s.get(mint)!.data.readUInt32LE(0), 0, "nobody can make more of it");
  assert.equal(s.get(mint)!.data.readBigUInt64LE(36), 10n ** 15n);

  const at = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const swap2 = Buffer.from("414b3f4ceb5b5b88", "hex"), who = buyer.publicKey, coins = ataOf(who, mint, TOKEN_2022);
  const order = (amount: bigint, mode: number) => { const b = Buffer.alloc(17); b.writeBigUInt64LE(amount); b[16] = mode; return Buffer.concat([swap2, b]); };
  const wrap = (n: bigint) => [...prepare({ payer: who, vault: who, mint }), SystemProgram.transfer({ fromPubkey: who, toPubkey: ataOf(who), lamports: n }), new TransactionInstruction({ programId: TOKEN, keys: [at(ataOf(who), true)], data: Buffer.from([17]) })];
  /** Partly filled if the curve sells out on the way. */
  const buy = (n: bigint) => send([...wrap(n), new TransactionInstruction({ programId: DBC, data: order(n, 1), keys: [
    at(AUTHORITY), at(config.publicKey), at(pool, true), at(ataOf(who), true), at(coins, true), at(vaultOf(pool, mint), true), at(vaultOf(pool, SOL), true), at(mint), at(SOL), at(who, false, true),
    at(TOKEN_2022), at(TOKEN), at(DBC), at(EVENTS), at(DBC),
  ] })], [buyer], 400_000);

  await pad.requestPayout(502, ada.publicKey.toBase58());
  await assert.rejects(pad.pay("81"), /nothing/);
  await buy(10_000_000_000n);
  c = await fresh();
  assert.equal(c.fees, "90000000", "1.25% of 10 SOL, less Meteora's fifth, is 0.1 SOL: 0.09 for the owner");
  assert.ok(c.cap > 50, `${c.cap}`);
  assert.equal(have({ publicKey: vault }), RESERVE);
  const bank = have(bot);
  await pad.pay("81");
  assert.deepEqual([have(ada), have(treasury), have({ publicKey: vault })], [90_000_000n, 10_000_000n, RESERVE]);
  t.diagnostic(`collecting the first time costs ${bank - have(bot)} lamports`);
  assert.equal((await fresh()).fees, "0");

  // a second time, and with the money shared
  await pad.fund.split(81, [{ id: 600, login: "bob", percent: 50 }]);
  await buy(10_000_000_000n);
  assert.deepEqual((await fresh()).due, { 502: "45000000", 600: "45000000" });
  const again = have(bot);
  await pad.pay("81");
  assert.equal(have(ada), 135_000_000n);
  assert.ok(again - have(bot) < 200_000n, `the bot gets its deposits back: ${again - have(bot)}`);
  await pad.fund.split(81, []);

  // a launchpad that refuses costs nothing but an error, and a vault with a wait can't fetch
  await buy(2_000_000_000n);
  const [multisigPda, held] = [new PublicKey((await row()).multisig), have(bot)];
  const lock = (timeLock: number) => send([squads.instructions.multisigSetTimeLock({ multisigPda, configAuthority: admin.publicKey, timeLock })], [admin], 200_000);
  await lock(60);
  await assert.rejects(pad.pay("81"), /wait/);
  await lock(0);
  assert.ok(held - have(bot) < 100_000n);

  // buyers finish the curve, and someone moves the coin to its own pool, as Meteora's keeper does
  await buy(100_000_000_000n);
  c = await fresh();
  assert.equal(Math.round(c.cap), 410);
  const nft = Keypair.generate(), later = dammPoolOf(mint);
  await send([new TransactionInstruction({ programId: DBC, data: Buffer.from("9ca9e66735e45040", "hex"), keys: [
    at(pool, true), at(DBC), at(config.publicKey), at(AUTHORITY, true), at(later, true), at(nft.publicKey, true, true), at(nftAccountOf(nft.publicKey), true), at(positionOf(nft.publicKey), true), at(DBC), at(DBC), at(DBC),
    at(DAMM_AUTHORITY), at(DAMM), at(mint, true), at(SOL, true), at(dammVaultOf(later, mint), true), at(dammVaultOf(later, SOL), true), at(vaultOf(pool, mint), true), at(vaultOf(pool, SOL), true), at(who, true, true),
    at(TOKEN_2022), at(TOKEN), at(TOKEN_2022), at(DAMM_EVENTS), at(SystemProgram.programId), at(DAMM_CONFIG),
  ] })], [nft, buyer], 800_000);
  assert.equal(Math.round((await fresh()).cap), 410, "the price carries on");
  assert.equal((await row()).position, undefined);
  await pad.settle();
  assert.equal((await row()).position, nft.publicKey.toBase58(), "the vault's locked money is found");
  const trade = (n: bigint) => send([...wrap(n), new TransactionInstruction({ programId: DAMM, data: order(n, 0), keys: [
    at(DAMM_AUTHORITY), at(later, true), at(ataOf(who), true), at(coins, true), at(dammVaultOf(later, mint), true), at(dammVaultOf(later, SOL), true), at(mint), at(SOL), at(who, false, true),
    at(TOKEN_2022), at(TOKEN), at(DAMM), at(DAMM_EVENTS), at(DAMM),
  ] })], [buyer], 400_000);
  const curveOnly = BigInt((await fresh()).fees);
  await trade(8_000_000_000n);
  const both = BigInt((await fresh()).fees), added = both - curveOnly;
  assert.ok(added >= 71_999_990n && added <= 72_000_000n, `1% of 8 SOL, and 90% of that: ${added}`);
  const was = have(ada);
  await pad.pay("81");
  assert.equal(have(ada) - was, both, "fees from the curve and from the pool, together");
  await trade(8_000_000_000n);
  await pad.pay("81");
  assert.ok(have(ada) - was - both >= 71_999_990n);
  const left = have({ publicKey: vault }) - RESERVE - 45_000_000n;
  assert.ok(left >= 0n && left < 5n, `all that stays is bob's part: ${left}`);
  assert.deepEqual([(await fresh()).due, (await fresh()).waiting], [{ 600: "45000000" }, undefined]);
});
