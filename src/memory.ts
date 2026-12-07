// Per-chat conversation memory in SQLite (bun:sqlite). Synchronous API.
import { config } from "./config";
import { db } from "./db";
import type { ChatTurn, Role } from "./types";

db.run(`
  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY,
    chat_id    TEXT    NOT NULL,
    role       TEXT    NOT NULL CHECK (role IN ('user', 'model')),
    text       TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  )
`);
db.run("CREATE INDEX IF NOT EXISTS idx_messages_chat_id_id ON messages (chat_id, id)");

const selectRecent = db.query<ChatTurn, [string, number]>(
  "SELECT role, text FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?",
);
const insertMessage = db.query<unknown, [string, Role, string, number]>(
  "INSERT INTO messages (chat_id, role, text, created_at) VALUES (?, ?, ?, ?)",
);
const deleteChat = db.query<unknown, [string]>("DELETE FROM messages WHERE chat_id = ?");

/**
 * Most recent turns, oldest first, within BOTH MAX_HISTORY_MESSAGES and
 * MAX_HISTORY_CHARS. Always starts with a 'user' turn (or is empty).
 */
export function getHistory(chatId: string): ChatTurn[] {
  const newestFirst = selectRecent.all(chatId, config.maxHistoryMessages);

  const kept: ChatTurn[] = [];
  let chars = 0;
  for (const turn of newestFirst) {
    if (chars + turn.text.length > config.maxHistoryChars) break;
    chars += turn.text.length;
    kept.push({ role: turn.role, text: turn.text });
  }

  kept.reverse();
  while (kept[0]?.role === "model") kept.shift();
  return kept;
}

const insertExchange = db.transaction((chatId: string, userText: string, modelText: string) => {
  const now = Date.now();
  insertMessage.run(chatId, "user", userText, now);
  insertMessage.run(chatId, "model", modelText, now);
});

/** Stores one user/model exchange atomically. */
export function appendExchange(chatId: string, userText: string, modelText: string): void {
  insertExchange(chatId, userText, modelText);
}

export function clearHistory(chatId: string): void {
  deleteChat.run(chatId);
}
