import { createBudget } from "./budget";
import { config } from "./config";
import { db } from "./db";
import { AttemptBlockedError, DailyQuotaError } from "./llm/errors";
import { generateReply } from "./llm/gemini";
import { errorFields, log } from "./log";
import { appendExchange, clearHistory, getHistory } from "./memory";
import { SYSTEM_PROMPT } from "./persona";
import { charLength, truncateChars } from "./text";

const ERROR_REPLY = "Sorry, my brain glitched. Try again in a sec.";
const RESET_REPLY = "Memory wiped. Fresh start.";
const TAPPED_OUT_REPLY = "I'm tapped out for today, catch you tomorrow.";

export const MAX_INPUT_CHARS = 4_000;
export const MAX_OUTPUT_CHARS = 4_000;

const budget = createBudget({
  db,
  limit: config.dailyRequestLimit,
  timeZone: config.quotaTimeZone,
});

/** Cap reached: the notice goes out once per chat per day, then silence. Never stored. */
function blockedReply(chatId: string): string | null {
  const notify = budget.claimNotice(chatId);
  log.info("budget_blocked", { chat: chatId, notice: notify });
  return notify ? TAPPED_OUT_REPLY : null;
}

/**
 * Returns the reply to send, or null to send nothing.
 * Logs carry metadata only (chat id, sizes, latency, outcome), never message text.
 */
export async function handleMessage(text: string, chatId: string): Promise<string | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const started = performance.now();
  let historyLength = 0;

  try {
    if (trimmed.toLowerCase() === "/reset") {
      clearHistory(chatId);
      log.info("memory_reset", { chat: chatId });
      return RESET_REPLY;
    }

    if (budget.isExhausted()) return blockedReply(chatId);

    let input = text;
    const inputChars = charLength(text);
    if (inputChars > MAX_INPUT_CHARS) {
      input = truncateChars(text, MAX_INPUT_CHARS);
      log.info("input_truncated", { chat: chatId, chars: inputChars, max: MAX_INPUT_CHARS });
    }

    const history = getHistory(chatId);
    historyLength = history.length;

    const result = await generateReply(history, input, SYSTEM_PROMPT, {
      beforeAttempt: () => budget.tryConsume(),
    });

    let reply = result.text;
    const replyChars = charLength(reply);
    if (replyChars > MAX_OUTPUT_CHARS) {
      reply = truncateChars(reply, MAX_OUTPUT_CHARS);
      log.info("output_truncated", { chat: chatId, chars: replyChars, max: MAX_OUTPUT_CHARS });
    }

    // Only real replies become memory; fallback and error replies never do.
    if (result.ok) appendExchange(chatId, input, reply);

    log.info("reply", {
      chat: chatId,
      history: historyLength,
      latency_ms: Math.round(performance.now() - started),
      ok: result.ok,
      used_today: budget.usedToday(),
    });
    return reply;
  } catch (err) {
    if (err instanceof AttemptBlockedError) return blockedReply(chatId);
    if (err instanceof DailyQuotaError) {
      // Google says today's quota is gone: stop trying until the next quota day.
      budget.markExhausted();
      return blockedReply(chatId);
    }
    log.error("reply_failed", {
      chat: chatId,
      history: historyLength,
      latency_ms: Math.round(performance.now() - started),
      ...errorFields(err),
    });
    return ERROR_REPLY;
  }
}
