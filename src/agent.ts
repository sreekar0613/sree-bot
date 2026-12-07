import { config } from "./config";
import { generateReply } from "./llm/gemini";
import { SYSTEM_PROMPT } from "./persona";

const ERROR_REPLY = "Sorry, my brain glitched. Try again in a sec.";

// Defensive: make sure the API key can never end up in a log line.
function redact(value: string): string {
  return value.split(config.geminiApiKey).join("[REDACTED]");
}

export async function handleMessage(text: string, chatId: string): Promise<string> {
  try {
    return await generateReply(text, SYSTEM_PROMPT);
  } catch (err) {
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(
      `[${new Date().toISOString()}] handleMessage failed (chat=${chatId}): ${redact(detail)}`,
    );
    return ERROR_REPLY;
  }
}
