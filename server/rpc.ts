import { fallback, http, type Transport } from "viem";

/** One or more RPC addresses, separated by commas. If one is down or refuses, the next is asked. */
export function rpc(urls: string, timeout = 30_000): Transport {
  const list = urls.split(",").map((u) => u.trim()).filter(Boolean);
  if (!list.length) throw new Error("No RPC address given");
  if (list.length === 1) return http(list[0], { timeout });
  return fallback(list.map((u) => http(u, { timeout: Math.min(timeout, 10_000), retryCount: 1 })), { retryCount: 1 });
}
