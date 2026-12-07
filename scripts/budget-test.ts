// Exercises src/budget.ts with an in-memory DB and a fake clock. Never calls Gemini.
import { Database } from "bun:sqlite";
import { createBudget } from "../src/budget";

const LIMIT = 3;
const TZ = "America/Los_Angeles";
let clock = new Date("2026-12-07T00:30:00Z"); // 2026-12-06 16:30 in Los Angeles
const capWarnings: string[] = [];
const quotaSyncs: string[] = [];

const db = new Database(":memory:");
const budget = createBudget({
  db,
  limit: LIMIT,
  timeZone: TZ,
  now: () => clock,
  onCapReached: (day) => {
    capWarnings.push(day);
    console.log(`        WARN daily_cap_reached day=${day} limit=${LIMIT}`);
  },
  onQuotaSynced: (day, used) => {
    quotaSyncs.push(day);
    console.log(`        WARN daily_quota_synced day=${day} used=${used} limit=${LIMIT}`);
  },
});

type Outcome = "ALLOWED" | "NOTICE" | "SILENT";
// Same gate as agent.ts: pre-check, then an atomic attempt; blocked -> notice once per chat/day.
// quota429 simulates the attempt coming back as a daily-quota 429 (DailyQuotaError).
function send(chat: string, quota429 = false): Outcome {
  if (budget.isExhausted() || !budget.tryConsume()) {
    return budget.claimNotice(chat) ? "NOTICE" : "SILENT";
  }
  if (quota429) {
    budget.markExhausted();
    return budget.claimNotice(chat) ? "NOTICE" : "SILENT";
  }
  return "ALLOWED";
}

const checks: Array<[string, boolean]> = [];
let n = 0;
function step(chat: string, expected: Outcome, quota429 = false): void {
  n++;
  const got = send(chat, quota429);
  console.log(
    `#${String(n).padStart(2)}  ${clock.toISOString()}  day=${budget.today()}  chat=${chat}${quota429 ? " (429 daily)" : "            "}  -> ${got.padEnd(7)}  used=${budget.usedToday()}/${LIMIT}`,
  );
  checks.push([`#${n} chat ${chat} is ${expected}`, got === expected]);
}

console.log(`limit=${LIMIT}  tz=${TZ}\n`);
console.log("Day 1: five attempts across chats A and B");
step("A", "ALLOWED");
step("B", "ALLOWED");
step("A", "ALLOWED");
step("B", "NOTICE"); // attempt 4: blocked, B's one notice
step("A", "NOTICE"); // attempt 5: blocked, A's one notice

console.log("\nMore messages the same day: notice already sent, so silence");
step("A", "SILENT");
step("B", "SILENT");

console.log("\nRestart: a new budget on the same DB keeps today's count");
const restarted = createBudget({ db, limit: LIMIT, timeZone: TZ, now: () => clock, onCapReached: () => {} });
console.log(`        restarted.usedToday()=${restarted.usedToday()} isExhausted=${restarted.isExhausted()}`);
checks.push(["count persists across restart", restarted.usedToday() === LIMIT && restarted.isExhausted()]);

console.log("\nUTC date has rolled over but Pacific has not (23:59:59 PT): still blocked");
clock = new Date("2026-12-07T07:59:59Z");
step("A", "SILENT");

console.log("\nPacific midnight: counter resets, notices re-arm");
clock = new Date("2026-12-07T08:00:00Z"); // 2026-12-07 00:00 in Los Angeles
step("A", "ALLOWED");
checks.push(["counter reset to 1 after rollover", budget.usedToday() === 1]);
step("B", "ALLOWED");
step("A", "ALLOWED");
step("B", "NOTICE"); // new day: B gets a fresh notice
step("A", "NOTICE");
step("A", "SILENT");

console.log("\nDay 3: Google returns a daily-quota 429 while our own count is only 2/3");
clock = new Date("2026-12-09T08:00:00Z"); // 2026-12-09 00:00 in Los Angeles
step("A", "ALLOWED");
step("B", "NOTICE", true); // the attempt counts (it was a real request), then the day is marked exhausted
const directAttempt = budget.tryConsume();
console.log(`        direct tryConsume() -> ${directAttempt}  used=${budget.usedToday()}/${LIMIT}  (1 attempt left on our count, still refused)`);
checks.push(["no attempt allowed after the sync, despite 2/3 used", !directAttempt && budget.usedToday() === 2]);
step("A", "NOTICE"); // first block for A today
step("A", "SILENT");
step("B", "SILENT");
checks.push(["sync again the same day is a no-op", budget.markExhausted() === false]);
const restarted2 = createBudget({ db, limit: LIMIT, timeZone: TZ, now: () => clock, onCapReached: () => {}, onQuotaSynced: () => {} });
checks.push(["exhausted flag persists across restart", restarted2.isExhausted()]);

console.log("\nDay 4: next Pacific midnight, the sync is cleared");
clock = new Date("2026-12-10T08:00:00Z");
step("A", "ALLOWED");
step("B", "ALLOWED");
checks.push(["counter reset to 2 after rollover", budget.usedToday() === 2]);

checks.push([`quota sync logged once, on day 3 only ${JSON.stringify(quotaSyncs)}`,
  JSON.stringify(quotaSyncs) === '["2026-12-09"]']);

console.log("\nMigration: a request_budget table from before the exhausted column");
const oldDb = new Database(":memory:");
oldDb.run("CREATE TABLE request_budget (day TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0, cap_logged INTEGER NOT NULL DEFAULT 0)");
oldDb.run("INSERT INTO request_budget (day, attempts) VALUES ('2026-12-06', 1)");
const migrated = createBudget({ db: oldDb, limit: LIMIT, timeZone: TZ, now: () => new Date("2026-12-07T00:30:00Z"), onCapReached: () => {}, onQuotaSynced: () => {} });
const cols = oldDb.query<{ name: string }, []>("PRAGMA table_info(request_budget)").all().map((c) => c.name);
console.log(`        columns: ${cols.join(", ")}  usedToday=${migrated.usedToday()}`);
checks.push(["old table migrated, existing count kept", cols.includes("exhausted") && migrated.usedToday() === 1 && migrated.markExhausted() && migrated.isExhausted()]);

// No daily_cap_reached on day 3: the quota sync is the only warning that day.
checks.push([`cap warning logged once per day ${JSON.stringify(capWarnings)}`,
  JSON.stringify(capWarnings) === '["2026-12-06","2026-12-07"]']);

console.log("\nResults:");
for (const [label, ok] of checks) console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
const allOk = checks.every(([, ok]) => ok);
console.log(allOk ? "\nALL CHECKS PASSED" : "\nSOME CHECKS FAILED");
process.exit(allOk ? 0 : 1);
