// Daily cap on LLM API attempts, persisted in SQLite so restarts don't reset it.
// The "day" is the calendar date in a configurable time zone, because provider
// quotas reset at local midnight (Gemini: midnight Pacific).
import type { Database } from "bun:sqlite";
import { log } from "./log";

export interface BudgetOptions {
  db: Database;
  /** Max attempts per day. */
  limit: number;
  /** IANA time zone the quota day is counted in. */
  timeZone: string;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** Called once per day, the first time the cap blocks something. Defaults to a warning log. */
  onCapReached?: (day: string, limit: number) => void;
  /** Called when markExhausted() first takes effect for a day. Defaults to a warning log. */
  onQuotaSynced?: (day: string, used: number) => void;
}

export interface Budget {
  /** Atomically checks the cap and counts one attempt. false = blocked, nothing counted. */
  tryConsume(): boolean;
  /** True when today's attempts have reached the limit or the day was marked exhausted. */
  isExhausted(): boolean;
  /**
   * The provider reported its daily quota used up: block all attempts for the rest
   * of today's quota day (persisted). Returns true the first time per day.
   */
  markExhausted(): boolean;
  /** True only the first time it is called for this chat today. */
  claimNotice(chatId: string): boolean;
  usedToday(): number;
  today(): string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** YYYY-MM-DD of `date` in `timeZone`. */
export function dayKey(date: Date, timeZone: string): string {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function createBudget(options: BudgetOptions): Budget {
  const { db, limit, timeZone } = options;
  const now = options.now ?? (() => new Date());
  const onCapReached =
    options.onCapReached ??
    ((day: string, max: number) => log.warn("daily_cap_reached", { day, limit: max, tz: timeZone }));
  const onQuotaSynced =
    options.onQuotaSynced ??
    ((day: string, used: number) =>
      log.warn("daily_quota_synced", { day, used, limit, tz: timeZone }));

  db.run(`
    CREATE TABLE IF NOT EXISTS request_budget (
      day        TEXT    PRIMARY KEY,
      attempts   INTEGER NOT NULL DEFAULT 0,
      cap_logged INTEGER NOT NULL DEFAULT 0,
      exhausted  INTEGER NOT NULL DEFAULT 0
    )
  `);
  // Migration: DBs created before the exhausted flag existed.
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(request_budget)").all();
  if (!columns.some((c) => c.name === "exhausted")) {
    db.run("ALTER TABLE request_budget ADD COLUMN exhausted INTEGER NOT NULL DEFAULT 0");
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS budget_notices (
      day     TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      PRIMARY KEY (day, chat_id)
    )
  `);

  const ensureDay = db.query<unknown, [string]>(
    "INSERT OR IGNORE INTO request_budget (day) VALUES (?)",
  );
  const consume = db.query<unknown, [string, number]>(
    "UPDATE request_budget SET attempts = attempts + 1 WHERE day = ? AND attempts < ? AND exhausted = 0",
  );
  const selectAttempts = db.query<{ attempts: number }, [string]>(
    "SELECT attempts FROM request_budget WHERE day = ?",
  );
  const selectExhausted = db.query<{ exhausted: number }, [string]>(
    "SELECT exhausted FROM request_budget WHERE day = ?",
  );
  // cap_logged = 1 too, so the sync warning is the only warning that day.
  const markDayExhausted = db.query<unknown, [string]>(
    "UPDATE request_budget SET exhausted = 1, cap_logged = 1 WHERE day = ? AND exhausted = 0",
  );
  const markCapLogged = db.query<unknown, [string]>(
    "UPDATE request_budget SET cap_logged = 1 WHERE day = ? AND cap_logged = 0",
  );
  const insertNotice = db.query<unknown, [string, string]>(
    "INSERT OR IGNORE INTO budget_notices (day, chat_id) VALUES (?, ?)",
  );
  const pruneNotices = db.query<unknown, [string]>("DELETE FROM budget_notices WHERE day < ?");

  const today = () => dayKey(now(), timeZone);

  function capHit(day: string): void {
    if (markCapLogged.run(day).changes === 1) onCapReached(day, limit);
  }

  // The conditional UPDATE is the atomic check-and-increment; IMMEDIATE takes the
  // write lock up front so another process using the same DB file can't interleave.
  const consumeTx = db.transaction((day: string): boolean => {
    ensureDay.run(day);
    if (consume.run(day, limit).changes === 1) return true;
    capHit(day);
    return false;
  });

  return {
    tryConsume: () => consumeTx.immediate(today()),
    isExhausted() {
      const day = today();
      const exhausted =
        (selectAttempts.get(day)?.attempts ?? 0) >= limit ||
        selectExhausted.get(day)?.exhausted === 1;
      if (exhausted) {
        ensureDay.run(day);
        capHit(day);
      }
      return exhausted;
    },
    markExhausted() {
      const day = today();
      ensureDay.run(day);
      if (markDayExhausted.run(day).changes !== 1) return false;
      onQuotaSynced(day, selectAttempts.get(day)?.attempts ?? 0);
      return true;
    },
    claimNotice(chatId) {
      const day = today();
      pruneNotices.run(day);
      return insertNotice.run(day, chatId).changes === 1;
    },
    usedToday: () => selectAttempts.get(today())?.attempts ?? 0,
    today,
  };
}
