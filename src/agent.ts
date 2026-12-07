import { config } from "./config";
import { generateReply } from "./llm/gemini";
import { appendExchange, clearHistory, getHistory } from "./memory";
import { SYSTEM_PROMPT } from "./persona";

const ERROR_REPLY = "Sorry, my brain glitched. Try again in a sec.";
const RESET_REPLY = "Memory wiped. Fresh start.";

// Defensive: make sure the API key can never end up in a log line.
function redact(value: string): string {
  return value.split(config.geminiApiKey).join("[REDACTED]");
}

const ts = () => new Date().toISOString();

// Logs carry metadata only (chat id, history size, latency, outcome), never message text.
export async function handleMessage(text: string, chatId: string): Promise<string> {
  const started = performance.now();
  let historyLength = 0;

  try {
    if (text.trim().toLowerCase() === "/reset") {
      clearHistory(chatId);
      console.log(`[${ts()}] chat=${chatId} reset`);
      return RESET_REPLY;
    }

    const history = getHistory(chatId);
    historyLength = history.length;

    const result = await generateReply(history, text, SYSTEM_PROMPT);
    // Only real replies become memory; fallback and error replies never do.
    if (result.ok) appendExchange(chatId, text, result.text);

    const latencyMs = Math.round(performance.now() - started);
    console.log(
      `[${ts()}] chat=${chatId} history=${historyLength} latency=${latencyMs}ms ok=${result.ok}`,
    );
    return result.text;
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(
      `[${ts()}] chat=${chatId} history=${historyLength} latency=${latencyMs}ms error: ${redact(detail)}`,
    );
    return ERROR_REPLY;
  }
}
