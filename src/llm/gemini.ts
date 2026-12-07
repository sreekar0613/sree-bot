// The ONLY file that imports @google/genai. Swap providers by replacing this module.
import { GoogleGenAI } from "@google/genai";
import { config } from "../config";

const TIMEOUT_MS = 30_000;
const FALLBACK_REPLY = "Hmm, I can't really answer that one. Try asking another way?";

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

export async function generateReply(userText: string, systemPrompt: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await ai.models.generateContent({
      model: config.geminiModel,
      contents: userText,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.8,
        maxOutputTokens: 500,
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
      return FALLBACK_REPLY;
    }
    return text;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Gemini request timed out after ${TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
