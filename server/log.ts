/** One safe line for the log. Full RPC errors include the node's URL, which often carries an API key. */
export function brief(e: unknown): string {
  const x = e as { shortMessage?: string; message?: string };
  return (x.shortMessage ?? x.message ?? "unknown error").split("\n")[0]!.replace(/https?:\/\/\S+/g, "<url>").slice(0, 200);
}
