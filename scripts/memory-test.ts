// Real Gemini, 3 API calls. Checks that memory is per chat and lands on disk.
import { Database } from "bun:sqlite";
import { handleMessage } from "../src/agent";
import { DB_PATH } from "../src/db";
import { clearHistory } from "../src/memory";

clearHistory("mem-a");
clearHistory("mem-b");

async function say(chatId: string, text: string): Promise<string> {
  const reply = (await handleMessage(text, chatId)) ?? "(no reply)";
  console.log(`${chatId} > ${text}\n${chatId} < ${reply}\n`);
  return reply;
}

await say("mem-a", "My favorite color is teal. Just say ok.");
const aReply = await say("mem-a", "What's my favorite color? One word.");
const bReply = await say("mem-b", "What's my favorite color? One word.");

const aKnows = /teal/i.test(aReply);
const bKnows = /teal/i.test(bReply);
console.log(`${aKnows ? "PASS" : "FAIL"}  mem-a remembers teal`);
console.log(`${!bKnows ? "PASS" : "FAIL"}  mem-b does not know (no leak across chats)`);

// Read with a fresh connection straight from the file to prove persistence.
const reader = new Database(DB_PATH, { readonly: true });
const row = reader
  .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?")
  .get("mem-a");
reader.close();
console.log(`\nmem-a rows on disk: ${row?.n ?? 0} (expect 4: 2 exchanges x user+model)`);

process.exit(aKnows && !bKnows ? 0 : 1);
