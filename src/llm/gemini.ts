// The ONLY file that imports @google/genai. Swap providers by replacing this module.
import {
  ApiError,
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type ThinkingConfig,
} from "@google/genai";
import { config } from "../config";
import { log } from "../log";
import type { ChatTurn, ReplyResult } from "../types";
import { AttemptBlockedError, DailyQuotaError, LlmError } from "./errors";

const FALLBACK_REPLY = "Hmm, I can't really answer that one. Try asking another way?";

// 429 retry policy. The SDK only retries internally when httpOptions.retryOptions
// is set; we leave it unset, so every retry happens here, never twice.
const BACKOFF_MS = [2_000, 4_000, 8_000];
const MAX_JITTER_MS = 1_000;
// A server-requested delay longer than this usually means a daily quota is gone: give up.
const MAX_SERVER_DELAY_MS = 60_000;

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

// Keep thinking from eating the 500-token output budget.
// Gemini 2.x: thinkingBudget 0 disables thinking (2.5 Pro's minimum is 128).
// Gemini 3+: thinking can't be fully disabled; MINIMAL is the lowest level.
function lowestThinking(model: string): ThinkingConfig {
  if (/gemini-2\.5-pro/.test(model)) return { thinkingBudget: 128 };
  if (/gemini-(1|2)[.-]/.test(model)) return { thinkingBudget: 0 };
  return { thinkingLevel: ThinkingLevel.MINIMAL };
}
const THINKING = lowestThinking(config.geminiModel);

interface GoogleErrorBody {
  error?: {
    status?: string;
    message?: string;
    details?: Array<{ "@type"?: string; retryDelay?: string }>;
  };
}

// ApiError.message is the raw JSON error body. Keep only what is safe and useful:
// HTTP status, status string, the human message, and RetryInfo.retryDelay ("17s").
function toLlmError(err: ApiError): LlmError {
  let body: GoogleErrorBody | undefined;
  try {
    body = JSON.parse(err.message) as GoogleErrorBody;
  } catch {
    // not JSON: fall back to the raw message
  }
  const retryInfo = body?.error?.details?.find((d) => d["@type"]?.endsWith("google.rpc.RetryInfo"));
  const seconds = retryInfo?.retryDelay ? Number.parseFloat(retryInfo.retryDelay) : NaN;
  return new LlmError({
    message: body?.error?.message ?? err.message,
    httpStatus: err.status,
    errorStatus: body?.error?.status,
    retryDelayMs: Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : undefined,
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Gemini wants Content[]: one { role, parts: [{ text }] } per turn, oldest first.
function toContents(history: ChatTurn[], userText: string): Content[] {
  return [
    ...history.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
    { role: "user", parts: [{ text: userText }] },
  ];
}

async function callOnce(contents: Content[], systemPrompt: string): Promise<ReplyResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.geminiTimeoutMs);

  try {
    const response = await ai.models.generateContent({
      model: config.geminiModel,
      contents,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.8,
        maxOutputTokens: 500,
        thinkingConfig: THINKING,
        abortSignal: controller.signal,
      },
    });

    const text = response.text?.trim();
    if (!text) {
      log.warn("gemini_empty_reply", {
        block_reason: response.promptFeedback?.blockReason ?? "none",
        finish_reason: response.candidates?.[0]?.finishReason ?? "none",
      });
      return { text: FALLBACK_REPLY, ok: false };
    }
    return { text, ok: true };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new LlmError({
        message: `Gemini request timed out after ${config.geminiTimeoutMs}ms`,
        errorStatus: "TIMEOUT",
      });
    }
    if (err instanceof ApiError) throw toLlmError(err);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface GenerateOptions {
  /** Called before EVERY API attempt, retries included. Return false to block it. */
  beforeAttempt?: () => boolean;
}

/**
 * Replies to `userText` given the earlier turns. ok=false means the model returned
 * nothing usable (empty or blocked) and `text` is a fallback. Failures throw
 * LlmError (DailyQuotaError when the daily quota is used up); a refused attempt
 * throws AttemptBlockedError.
 */
export async function generateReply(
  history: ChatTurn[],
  userText: string,
  systemPrompt: string,
  options: GenerateOptions = {},
): Promise<ReplyResult> {
  const contents = toContents(history, userText);
  for (let attempt = 0; ; attempt++) {
    if (options.beforeAttempt && !options.beforeAttempt()) throw new AttemptBlockedError();
    try {
      return await callOnce(contents, systemPrompt);
    } catch (err) {
      const backoff = BACKOFF_MS[attempt];
      if (!(err instanceof LlmError) || !err.rateLimited) throw err;
      // A very long server delay means the daily quota is gone: retrying is pointless.
      if (err.retryDelayMs !== undefined && err.retryDelayMs > MAX_SERVER_DELAY_MS) {
        throw new DailyQuotaError(err);
      }
      if (backoff === undefined) throw err;

      const delayMs = Math.round(
        Math.max(backoff + Math.random() * MAX_JITTER_MS, err.retryDelayMs ?? 0),
      );
      log.warn("gemini_retry", {
        retry: `${attempt + 1}/${BACKOFF_MS.length}`,
        delay_ms: delayMs,
        http_status: err.httpStatus,
        err_status: err.errorStatus,
      });
      await sleep(delayMs);
    }
  }
}
