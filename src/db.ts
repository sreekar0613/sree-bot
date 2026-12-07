// The single SQLite connection for the app: <project root>/data/sree-bot.db.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const DB_PATH = fileURLToPath(new URL("../data/sree-bot.db", import.meta.url));

mkdirSync(dirname(DB_PATH), { recursive: true });
export const db = new Database(DB_PATH, { create: true });
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA busy_timeout = 5000");

let closed = false;
export function closeDb(): void {
  if (closed) return;
  closed = true;
  db.close();
}
