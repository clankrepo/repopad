import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import * as squads from "@sqds/multisig";
import { available, solanaFork } from "../demo/solana.ts";
import { collect, create, curveOf, feesOf, PumpPad, read } from "../server/pumpfun.ts";
import { RESERVE } from "../server/solana.ts";
import { FileStore } from "../server/store.ts";

const k = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const show = (ix: TransactionInstruction) => ({ p: ix.programId.toBase58(), d: ix.data.toString("hex"), k: ix.keys.map((x) => x.pubkey.toBase58() + (x.isSigner ? " s" : "") + (x.isWritable ? " w" : "")) });
// recorded from @pump-fun/pump-sdk 4.3.2: createV2, sweepCreatorFee on the curve and on the pool, transferCreatorFeesToPump, collectCreatorFee
const CREATE = {"p": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", "d": "d6904cec5f8b31b40a00000054696e792051756575650500000051554555452100000068747470733a2f2f7777772e636c616e6b7265706f2e78797a2f6d6574612f38318139770ea87d175f56a35466c34c7ecccb8d8a91b4ee37a25df60f5b8fc9b3940000000000000000000000", "k": ["GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse s w", "TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM", "FjeEjSjjNXkEwmMoMGGhzdQR4wWzTutsdC33EykvpTM9 w", "6oBKWbdAw3aGeYJBJr5efXJMUPaGGZt23Q11BXGbCJQy w", "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf", "AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w", "11111111111111111111111111111111", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e w", "13ec7XdrjF3h3YcqBTFDSReRcUFwbCnJaAQspM4j6DDJ", "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s w", "8ZK6XEALz2g9TNzxMYXu5rwXq4LsVLXNEzdAJA86cQw5 w", "3ToZBTzTTFUkXqy6oQEAswaLv6KV4XyzYwvjFciy7N7a w", "Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1", "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"]};
const COLLECT = [
  {"p": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", "d": "20f6bf3408c949ba", "k": ["AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w", "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf", "GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse", "So11111111111111111111111111111111111111112", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "11111111111111111111111111111111", "FjeEjSjjNXkEwmMoMGGhzdQR4wWzTutsdC33EykvpTM9 w", "J1gKz2A2WVnmvJSngySxA1Xim5B7ZbKA89a2XwZaZs35 w", "Ad5NrEzq23GJxsswXSRWzrwyPC4D5QUTtyRBeJYycYce w", "8vvJzN9ktnYaSY7qfxNBsqJbB6RNKX7ZC5VrvwiRsYkY w", "Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1", "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"]},
  {"p": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", "d": "20f6bf3408c949ba", "k": ["AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9 s w", "ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw", "5RRdauoBR99xTvtkY9J9TqDNUcsweqrDvpaq8ev54cyF w", "So11111111111111111111111111111111111111112", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "HNFks8xb4amaM1viAC4yBzgS6t834BScK8A3WhxMdN4L w", "7CixzaNcQhhMUBGgCHxwZFdyRH3qU9kxmP9JGveSsZGv", "EGKYK1PKgQ95CzpfPX8sjuWCoEnDy13Hqe9isecYzCn9 w", "11111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR", "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"]},
  {"p": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", "d": "8b348655e4e56cf1", "k": ["So11111111111111111111111111111111111111112", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "11111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu", "7CixzaNcQhhMUBGgCHxwZFdyRH3qU9kxmP9JGveSsZGv w", "EGKYK1PKgQ95CzpfPX8sjuWCoEnDy13Hqe9isecYzCn9 w", "Ad5NrEzq23GJxsswXSRWzrwyPC4D5QUTtyRBeJYycYce w", "GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR", "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"]},
  {"p": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", "d": "1416567bc61cdb84", "k": ["9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu w", "Ad5NrEzq23GJxsswXSRWzrwyPC4D5QUTtyRBeJYycYce w", "11111111111111111111111111111111", "Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1", "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"]},
];

test("the pump.fun instructions are what its own library builds", () => {
  const who = { payer: k(1).publicKey, creator: k(2).publicKey, mint: k(3).publicKey };
  assert.deepEqual(show(create({ ...who, name: "Tiny Queue", symbol: "QUEUE", uri: "https://www.clankrepo.xyz/meta/81" })), CREATE);
  const pool = Buffer.alloc(301);
  new PublicKey(COLLECT[1]!.k[5]!.split(" ")[0]!).toBuffer().copy(pool, 171);
  assert.deepEqual(collect({ ...who, pool }).map(show), COLLECT);
  assert.deepEqual(collect({ ...who, pool: null }).map(show), [COLLECT[0], COLLECT[3]]);
});

test("reads what a pump.fun coin has earned, before and after it moves to PumpSwap", () => {
  const me = k(2).publicKey, account = (lamports: number, data = Buffer.alloc(0)) => ({ lamports, data, executable: false, owner: me });
  const curve = (creator: PublicKey, fee: bigint) => { const b = Buffer.alloc(206); b.writeBigUInt64LE(1_073_000_000_000_000n, 8); b.writeBigUInt64LE(30_000_000_000n, 16); b.writeBigUInt64LE(10n ** 15n, 40); creator.toBuffer().copy(b, 49); b.writeBigUInt64LE(fee, 125); return account(1, b); };
  const holds = (n: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(n, 64); return account(1, b); };
  const pool = (creator: PublicKey, off: bigint, fee: bigint) => { const b = Buffer.alloc(301); creator.toBuffer().copy(b, 211); b.writeBigUInt64LE(BigInt.asUintN(64, off), 245); b.writeBigInt64LE(off >> 64n, 253); b.writeBigUInt64LE(fee, 279); return account(1, b); };
  assert.deepEqual(read([], me), { ours: false, poolOurs: false, owed: 0n, cap: 0 });
  const early = read([curve(me, 7n), account(890_880 + 5), null, null, null, null], me);
  assert.equal(early.owed, 12n);
  assert.ok(early.cap > 27.9 && early.cap < 28);
  assert.equal(read([curve(me, 0n), account(329_600), null, null], me).owed, 0n, "the rent isn't a fee");
  const late = [curve(me, 0n), null, pool(me, -1_000_000_000n, 3_000_000n), holds(4_000_000n), holds(10n ** 14n), holds(101_000_000_000n)];
  assert.deepEqual([read(late, me).owed, Math.round(read(late, me).cap)], [7_000_000n, 1000]);
  assert.equal(read([curve(me, 0n), null, pool(me, 0n, 1_000n), holds(1_000n)], me).owed, 0n, "too little for pump.fun to move");
  const lost = read([curve(k(9).publicKey, 50n), account(890_880 + 5), pool(k(9).publicKey, 0n, 9_000_000n), holds(0n)], me);
  assert.deepEqual([lost.ours, lost.poolOurs, lost.owed], [false, false, 5n], "a coin handed to someone else only counts what's already ours");
});

test("on real Solana programs: launch on pump.fun, earn, collect", { skip: !available && "LiteSVM has no Windows build", timeout: 110_000 }, async (t) => {
  const s = await solanaFork(squads.getProgramConfigPda({})[0]);
  t.after(s.stop);
  const bot = Keypair.generate(), admin = Keypair.generate(), treasury = Keypair.generate(), ada = Keypair.generate();
  s.fund(bot.publicKey, 100_000_000);
  const store = new FileStore(join(mkdtempSync(join(tmpdir(), "rc-pump-")), "s.json"));
  const make = () => new PumpPad(s.connection, bot, store, { admin: admin.publicKey, treasury: treasury.publicKey, dailyLimit: 2 });
  const pad = make(), fresh = async () => (await make().coins())[0]!;
  const have = (x: { publicKey: PublicKey }) => BigInt(s.get(x.publicKey)?.lamports ?? 0);
  const order = { repoId: 81, accountId: 502, repo: "lin/queue", name: "Tiny Queue", symbol: "QUEUE", contractURI: "https://www.clankrepo.xyz/meta/81", logo: "", description: "" };

  const before = have(bot), token = await pad.launch(order);
  assert.ok(before - have(bot) < 9_000_000n, `cost ${before - have(bot)}`);
  assert.equal(await make().launch(order), token, "asking again gives the same coin");
  assert.equal(s.sent.length, 2, "and sends nothing");
  assert.ok(s.sent[1]!.logs.some((l) => l.includes("clankrepo repo=81 owner=502")));
  let c = await fresh();
  assert.deepEqual([c.pad, c.repoId, c.accountId, c.token, c.symbol, c.fees], ["pumpfun", "81", "502", token, "QUEUE", "0"]);
  assert.ok(c.cap > 20 && c.cap < 40, `start value ${c.cap} SOL`);

  const row = JSON.parse((await store.read("pumpfun:coins"))!)[81], mint = new PublicKey(token);
  const [vault] = squads.getVaultPda({ multisigPda: new PublicKey(row.multisig), index: 0 }), curve = curveOf(mint);
  assert.ok(s.get(curve)!.data.subarray(49, 81).equals(vault.toBuffer()), "the coin's vault is its creator");

  // one part of the fees beside the curve, as older trades leave them, and one part still on it, as newer ones do
  const earn = (beside: number, on: number) => {
    s.fund(feesOf(vault), beside);
    const a = s.get(curve)!, data = Buffer.from(a.data);
    data.writeBigUInt64LE(data.readBigUInt64LE(125) + BigInt(on), 125);
    s.set(curve, { ...a, data, lamports: a.lamports + on });
  };
  earn(890_880 + 5_000_000, 1_000_000);
  await pad.requestPayout(502, ada.publicKey.toBase58());
  await assert.rejects(pad.pay("81"), /nothing/, "too little");
  earn(595_000_000, 399_000_000);
  assert.equal((await fresh()).fees, "900000000");
  assert.equal(BigInt(s.get(vault)!.lamports), RESERVE, "nothing has moved yet");
  await pad.pay("81");
  // pump.fun keeps back a little less than we allow for, so slightly more can arrive
  const got = have(ada), cut = have(treasury), total = got + cut;
  assert.ok(total >= 1_000_000_000n && total < 1_001_000_000n, `paid ${total}`);
  assert.equal(cut, total / 10n);
  assert.equal(BigInt(s.get(vault)!.lamports), RESERVE);
  c = await fresh();
  assert.deepEqual([c.fees, c.waiting], ["0", undefined]);
  await assert.rejects(pad.pay("81"), /nothing/);

  // fees that reached the vault on their own are paid too, and a second collection works
  s.fund(vault, 100_000_000);
  earn(0, 100_000_000);
  await pad.pay("81");
  assert.equal(have(ada) - got, 180_000_000n);

  // the same repo has different keys on each launchpad
  const { StonkPad } = await import("../server/stonkfun.ts");
  assert.notEqual(await new StonkPad(s.connection, bot, new FileStore(join(mkdtempSync(join(tmpdir(), "rc-pump-")), "s.json")), { admin: admin.publicKey, treasury: treasury.publicKey, dailyLimit: 2 }).tokenOf(81), token);
});
