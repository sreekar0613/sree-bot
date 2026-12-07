// Loads and validates environment variables.
// Bun reads .env automatically, so no dotenv import is needed.
// Never log values from here: they include secrets. (LOG_LEVEL is read by log.ts.)
import { registerSecret } from "./log";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. Add it to .env (see .env.example).`,
    );
  }
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

function integer(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}").`);
  }
  return value;
}

function timeZone(name: string, fallback: string): string {
  const value = optional(name, fallback);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    throw new Error(`${name} must be an IANA time zone like America/Los_Angeles (got "${value}").`);
  }
  return value;
}

export const config = {
  geminiApiKey: required("GEMINI_API_KEY"),
  geminiModel: optional("GEMINI_MODEL", "gemini-3.5-flash"),
  geminiTimeoutMs: integer("GEMINI_TIMEOUT_MS", 20_000, 1_000, 300_000),
  maxConcurrent: integer("MAX_CONCURRENT", 2, 1, 50),
  geminiRpm: integer("GEMINI_RPM", 10, 1, 10_000),
  dailyRequestLimit: integer("DAILY_REQUEST_LIMIT", 18, 0, 1_000_000),
  quotaTimeZone: timeZone("QUOTA_TIMEZONE", "America/Los_Angeles"),
  maxHistoryMessages: integer("MAX_HISTORY_MESSAGES", 20, 0, 1_000),
  maxHistoryChars: integer("MAX_HISTORY_CHARS", 8_000, 0, 1_000_000),
} as const;

registerSecret(config.geminiApiKey);
