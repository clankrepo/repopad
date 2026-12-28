// Finds a salt that gives the token a Clanker v5 address (ending in 0xcccc). ClankRepoPad calls Clanker directly:
//   scoped = keccak(abi.encode(pad, salt));  token = create2(tokenDeployer, scoped, initCodeHash)
import { setImmediate as breathe } from "node:timers/promises";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";

export async function mineSalt(pad: Address, deployer: Address, initCodeHash: Hex): Promise<{ salt: Hex; token: Address }> {
  const a = new Uint8Array(64);
  a.set(hexToBytes(pad), 12);
  crypto.getRandomValues(a.subarray(32, 56));
  const counter = new DataView(a.buffer, 56, 8);
  const c = new Uint8Array(85);
  c[0] = 0xff;
  c.set(hexToBytes(deployer), 1);
  c.set(hexToBytes(initCodeHash), 53);
  for (let n = 0; n < 5_000_000; n++) {
    if (n % 500 === 499) await breathe(); // keep the site answering while this runs
    counter.setUint32(4, n);
    c.set(keccak_256(a), 21);
    const h = keccak_256(c);
    if (h[30] === 0xcc && h[31] === 0xcc) {
      return { salt: bytesToHex(a.subarray(32)), token: bytesToHex(h.subarray(12)) as Address };
    }
  }
  throw new Error("no salt found");
}
