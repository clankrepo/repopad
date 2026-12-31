// A pretend Solana holding copies of the real programs our Solana launches use, so launches and withdrawals run for real,
// including the day's wait. LiteSVM, which does this, has no Windows build: `available` says whether it can run here.
import { Connection, PublicKey, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import type { LiteSVM as Svm } from "litesvm";

const REAL = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
export const lite = await import("litesvm").catch(() => null);
export const available = lite !== null;
const PROGRAMS = ["SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf", "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", "MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e",
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG"];
const COPIED = [
  "So11111111111111111111111111111111111111112", "6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX", "4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7",
  "GvAsQKFETH8YwRWxAYLFUy6L83frgHRsnw1FwC1asmJJ", "9emka7JGUqvjzXvd95KQTPBEdBU6Ds43f238jXhBvUmN",
  // pump.fun's settings, and those of the Mayhem program its launches pass through
  "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf", "13ec7XdrjF3h3YcqBTFDSReRcUFwbCnJaAQspM4j6DDJ", "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s",
  // what Meteora moves our own launchpad's sold-out coins with
  "A8gMrEPJkacWkcb3DGwtJwTe16HktSEfvwtuDh2MCtck", "FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM",
];

export async function solanaFork(squadsConfig: PublicKey) {
  if (!lite) throw new Error("LiteSVM has no build for this system");
  const real = new Connection(REAL, "confirmed");
  const programs = PROGRAMS.map((p) => new PublicKey(p));
  const heads = await real.getMultipleAccountsInfo(programs);
  const codes = await real.getMultipleAccountsInfo(heads.map((h) => new PublicKey(h!.data.subarray(4, 36))));
  const copied = [...COPIED.map((k) => new PublicKey(k)), squadsConfig];
  const accounts = await real.getMultipleAccountsInfo(copied);

  const svm: Svm = new lite.LiteSVM().withTransactionHistory(0n);
  const set = (key: PublicKey, a: AccountInfo<Buffer>) => svm.setAccount({
    address: key.toBase58(), data: new Uint8Array(a.data), executable: a.executable, lamports: BigInt(a.lamports), programAddress: a.owner.toBase58(), space: BigInt(a.data.length),
  } as any);
  programs.forEach((p, i) => svm.addProgram(p.toBase58() as any, new Uint8Array(codes[i]!.data.subarray(45))));
  // StonkFun publishes the addresses of some accounts before it creates them
  accounts.forEach((a, i) => { if (a) set(copied[i]!, a); });

  let shift = 0;
  const tellTime = () => { const c = svm.getClock(); c.unixTimestamp = BigInt(Math.floor(Date.now() / 1000)); svm.setClock(c); };
  const realNow = Date.now;
  Date.now = () => realNow() + shift * 1000;
  tellTime();

  const get = (k: PublicKey): AccountInfo<Buffer> | null => {
    const a = svm.getAccount(k.toBase58() as any) as any;
    if (!a.exists || (a.lamports === 0n && !a.data.length)) return null;
    return { data: Buffer.from(a.data), executable: a.executable, lamports: Number(a.lamports), owner: new PublicKey(a.programAddress) };
  };
  const pack = (tx: VersionedTransaction) => ({
    messageBytes: tx.message.serialize(),
    signatures: Object.fromEntries(tx.signatures.map((s, i) => [tx.message.staticAccountKeys[i]!.toBase58(), s])),
  }) as any;
  const failed = (r: unknown) => r instanceof lite.FailedTransactionMetadata;
  const sent: { logs: string[]; tx: VersionedTransaction }[] = [];
  /** The parts of a Solana connection that the server uses. */
  const connection = {
    getAccountInfo: async (k: PublicKey) => get(k),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get),
    /** Only knows accounts that some transaction has named. */
    getTokenAccountsByOwner: async (owner: PublicKey, { programId }: { programId: PublicKey }) => ({
      value: [...new Set(sent.flatMap((x) => x.tx.message.staticAccountKeys.map(String)))].map((pubkey) => ({ pubkey: new PublicKey(pubkey), account: get(new PublicKey(pubkey))! }))
        .filter(({ account: a }) => a?.owner.equals(programId) && a.data.length >= 165 && a.data.subarray(32, 64).equals(owner.toBuffer())),
    }),
    getMinimumBalanceForRentExemption: async (size: number) => Number(svm.minimumBalanceForRentExemption(BigInt(size))),
    getBalance: async (k: PublicKey) => get(k)?.lamports ?? 0,
    getLatestBlockhash: async () => ({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1e9 }),
    getBlockHeight: async () => 1,
    simulateTransaction: async (tx: VersionedTransaction, o: any) => {
      svm.withSigverify(o?.sigVerify !== false);
      const r = svm.simulateTransaction(pack(tx)) as any;
      svm.withSigverify(true);
      if (failed(r)) return { value: { err: String(r.err()), logs: r.meta().logs() } };
      if (!o?.accounts) return { value: { err: null, logs: r.meta().logs() } };
      const after = r.postAccounts().find((a: any) => a.address === o.accounts.addresses[0]);
      return { value: { err: null, logs: r.meta().logs(), accounts: [{ lamports: Number(after.lamports) }] } };
    },
    sendRawTransaction: async (raw: Uint8Array) => {
      tellTime();
      const tx = VersionedTransaction.deserialize(raw), r = svm.sendTransaction(pack(tx)) as any;
      if (failed(r)) throw new Error(`refused: ${r.err()} ${r.meta().logs().slice(-4).join(" | ")}`);
      sent.push({ logs: r.logs(), tx });
      svm.expireBlockhash();
      return "sig";
    },
    getSignatureStatuses: async () => ({ value: [{ err: null, confirmationStatus: "confirmed" }] }),
  };
  return {
    connection: connection as unknown as Connection, sent, get, set,
    fund: (k: PublicKey, lamports: number) => { svm.airdrop(k.toBase58() as any, BigInt(lamports) as any); },
    skip: (seconds: number) => { shift += seconds; tellTime(); },
    stop: () => { Date.now = realNow; },
  };
}
