// One-line structured logs: `<ISO time> <LEVEL> <event> key=value ...`.
// Rules: never pass message text in fields; secrets registered here are redacted.
// Writes through console.* on purpose: the terminal provider captures the console
// so log lines don't corrupt its TUI.
import { LlmError } from "./llm/errors";
import { truncateChars } from "./text";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function readLevel(): Level {
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
  if (!raw) return "info";
  if (raw in ORDER) return raw as Level;
  throw new Error(`LOG_LEVEL must be one of debug, info, warn, error (got "${raw}").`);
}
const threshold = ORDER[readLevel()];

const secrets = new Set<string>();
/** Any registered value is replaced with [REDACTED] in every log line. */
export function registerSecret(value: string): void {
  if (value.length >= 8) secrets.add(value); // tiny values would mangle unrelated text
}

export type FieldValue = string | number | boolean | null | undefined;
export type Fields = Record<string, FieldValue>;

function formatValue(value: Exclude<FieldValue, undefined>): string {
  if (typeof value !== "string") return String(value);
  // Bare when safe; otherwise JSON-quoted, which also escapes newlines (one line, always).
  return /^[\w.:/@+-]+$/.test(value) ? value : JSON.stringify(value);
}

function emit(level: Level, event: string, fields: Fields = {}): void {
  if (ORDER[level] < threshold) return;
  let line = `${new Date().toISOString()} ${level.toUpperCase()} ${event}`;
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) line += ` ${key}=${formatValue(value)}`;
  }
  for (const secret of secrets) line = line.split(secret).join("[REDACTED]");
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
}

export const log = {
  debug: (event: string, fields?: Fields) => emit("debug", event, fields),
  info: (event: string, fields?: Fields) => emit("info", event, fields),
  warn: (event: string, fields?: Fields) => emit("warn", event, fields),
  error: (event: string, fields?: Fields) => emit("error", event, fields),
};

const MAX_ERROR_MESSAGE_CHARS = 200;

/** Safe, short fields for an error: never a full provider body or a multi-line stack. */
export function errorFields(err: unknown): Fields {
  // Name check too: instanceof fails if the module is ever loaded twice (e.g. two import paths).
  if (
    err instanceof LlmError ||
    (err instanceof Error && (err.name === "LlmError" || err.name === "DailyQuotaError"))
  ) {
    const e = err as LlmError;
    return {
      err: e.name,
      http_status: e.httpStatus,
      err_status: e.errorStatus,
      err_msg: truncateChars(e.message, MAX_ERROR_MESSAGE_CHARS),
    };
  }
  if (err instanceof Error) {
    const frame = err.stack?.split("\n").find((l) => l.trim().startsWith("at "));
    return {
      err: err.name,
      err_msg: truncateChars(err.message, MAX_ERROR_MESSAGE_CHARS),
      at: frame?.trim().slice(3),
    };
  }
  return { err: typeof err, err_msg: truncateChars(String(err), MAX_ERROR_MESSAGE_CHARS) };
}
