// npm run telegram-setup: finds your chat id and sends a test message. Message your bot first.
import { Telegram } from "../server/telegram.ts";

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) throw new Error("Put TELEGRAM_BOT_TOKEN in .env first");
const chosen = process.env.TELEGRAM_CHAT_ID?.trim();
if (chosen) {
  await new Telegram(token, chosen).send("ClankRepo alerts are connected. This is a test.");
  console.log("Test message sent.");
} else {
  const chats = await new Telegram(token, "").chats();
  if (!chats.length) console.log("No messages yet. Open your bot in Telegram, press Start, then run this again.");
  for (const c of chats) console.log(`${c.name}: add TELEGRAM_CHAT_ID=${c.id} to .env`);
}
