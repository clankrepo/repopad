export class Telegram {
  private base: string;
  private chat: string;
  constructor(token: string, chat: string, api = "https://api.telegram.org") {
    this.base = `${api}/bot${token}`;
    this.chat = chat;
  }
  /** Errors never include the address, because it contains the token. */
  private async call(method: string, body: object): Promise<any> {
    const r = await fetch(`${this.base}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => { throw new Error("Telegram can't be reached"); });
    const v = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
    if (!v.ok) throw new Error(`Telegram refused: ${v.description ?? r.status}`);
    return v.result;
  }
  send = (text: string) => this.call("sendMessage", { chat_id: this.chat, text, link_preview_options: { is_disabled: true } });
  /** Private chats that wrote to the bot lately. */
  async chats(): Promise<{ id: number; name: string }[]> {
    const updates = (await this.call("getUpdates", {})) as { message?: { chat: { id: number; type: string; first_name?: string; username?: string } } }[];
    const found = new Map<number, string>();
    for (const u of updates) {
      const c = u.message?.chat;
      if (c?.type === "private") found.set(c.id, [c.first_name, c.username && `@${c.username}`].filter(Boolean).join(" "));
    }
    return [...found].map(([id, name]) => ({ id, name }));
  }
}
