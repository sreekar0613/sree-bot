// The ONLY file that imports @google/genai. Swap providers by replacing this module.
import {
  ApiError,
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type ThinkingConfig,
} from "@google/genai";
import { config } from "../config";
import type { ChatTurn, ReplyResult } from "../types";

const TIMEOUT_MS = 30_000; // per attempt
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

function isRateLimited(err: unknown): err is ApiError {
  return (
    err instanceof ApiError && (err.status === 429 || err.message.includes("RESOURCE_EXHAUSTED"))
  );
}

// ApiError.message is the JSON error body; on 429 it usually carries
// google.rpc.RetryInfo with retryDelay like "17s" or "1.5s".
function serverRetryDelayMs(err: ApiError): number | undefined {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(err.message);
  return match?.[1] ? Math.ceil(Number(match[1]) * 1000) : undefined;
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
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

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
      const blockReason = response.promptFeedback?.blockReason;
      const finishReason = response.candidates?.[0]?.finishReason;
      console.warn(
        `[gemini] empty reply (blockReason=${blockReason ?? "none"}, finishReason=${finishReason ?? "none"})`,
      );
      return { text: FALLBACK_REPLY, ok: false };
    }
    return { text, ok: true };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Gemini request timed out after ${TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Replies to `userText` given the earlier turns. ok=false means the model returned
 * nothing usable (empty or blocked) and `text` is a fallback; real errors throw.
 */
export async function generateReply(
  history: ChatTurn[],
  userText: string,
  systemPrompt: string,
): Promise<ReplyResult> {
  const contents = toContents(history, userText);
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(contents, systemPrompt);
    } catch (err) {
      const backoff = BACKOFF_MS[attempt];
      if (!isRateLimited(err) || backoff === undefined) throw err;

      const serverDelay = serverRetryDelayMs(err);
      if (serverDelay !== undefined && serverDelay > MAX_SERVER_DELAY_MS) throw err;

      const delay = Math.max(backoff + Math.random() * MAX_JITTER_MS, serverDelay ?? 0);
      console.warn(
        `[gemini] rate limited (429), retry ${attempt + 1}/${BACKOFF_MS.length} in ${(delay / 1000).toFixed(1)}s`,
      );
      await sleep(delay);
    }
  }
}
