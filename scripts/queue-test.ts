// Exercises src/queue.ts with fake tasks. Never calls Gemini and needs no .env.
import { createQueue } from "../src/queue";

const MAX_CONCURRENT = 2;
// The limiter is scaled down (4 per 2 s instead of 10 per 60 s) so its effect
// shows up within a few seconds.
const RPM = 4;
const WINDOW_MS = 2_000;

const queue = createQueue({ maxConcurrent: MAX_CONCURRENT, rpm: RPM, windowMs: WINDOW_MS });

const t0 = performance.now();
const now = () => Math.round(performance.now() - t0);
const log = (msg: string) => console.log(`${String(now()).padStart(5)}ms  ${msg}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let running = 0;
let maxRunning = 0;
const runningByChat: Record<string, number> = {};
let maxRunningPerChat = 0;
const startTimes: number[] = [];
const startOrder: Record<string, number[]> = {};
const doneOrder: Record<string, number[]> = {};
let backlogNotices = 0;

// 12 messages at once: 7 into chat A (cap is 5), 3 into B, 2 into C, interleaved.
const plan: Array<[chat: string, n: number]> = [
  ["A", 1], ["B", 1], ["A", 2], ["C", 1], ["A", 3], ["B", 2],
  ["A", 4], ["A", 5], ["C", 2], ["A", 6], ["B", 3], ["A", 7],
];

log(`config: MAX_CONCURRENT=${MAX_CONCURRENT}, limiter=${RPM} starts per ${WINDOW_MS}ms, backlog cap=5/chat`);
for (const [chat, n] of plan) {
  const id = `${chat}${n}`;
  queue.enqueue(
    chat,
    async () => {
      running++;
      runningByChat[chat] = (runningByChat[chat] ?? 0) + 1;
      maxRunning = Math.max(maxRunning, running);
      maxRunningPerChat = Math.max(maxRunningPerChat, runningByChat[chat]);
      startTimes.push(now());
      (startOrder[chat] ??= []).push(n);
      log(`START ${id}   inFlight=${running}`);
      await sleep(300 + Math.random() * 500);
      running--;
      runningByChat[chat]!--;
      (doneOrder[chat] ??= []).push(n);
      log(`END   ${id}   inFlight=${running}`);
    },
    async (text) => {
      backlogNotices++;
      log(`BACKLOG notice to chat ${chat} (triggered by ${id}): "${text}"`);
    },
  );
}
log(`all 12 enqueued, stats=${JSON.stringify(queue.stats())}`);

// Wait until the queue drains.
while (queue.stats().inFlight > 0 || queue.stats().queuedTotal > 0) await sleep(25);
await sleep(50);

// Checks.
const isAscending = (xs: number[]) => xs.every((x, i) => i === 0 || x > xs[i - 1]!);
const maxInWindow = Math.max(
  ...startTimes.map((s) => startTimes.filter((x) => x >= s && x < s + WINDOW_MS).length),
);
const ran = new Set(Object.entries(startOrder).flatMap(([c, ns]) => ns.map((n) => `${c}${n}`)));
const dropped = plan.map(([c, n]) => `${c}${n}`).filter((id) => !ran.has(id));

const checks: Array<[string, boolean]> = [
  [`per-chat start order ascending ${JSON.stringify(startOrder)}`, Object.values(startOrder).every(isAscending)],
  [`per-chat done order ascending  ${JSON.stringify(doneOrder)}`, Object.values(doneOrder).every(isAscending)],
  [`max running in one chat = ${maxRunningPerChat} (must be 1)`, maxRunningPerChat === 1],
  [`max inFlight = ${maxRunning} (must be <= ${MAX_CONCURRENT})`, maxRunning <= MAX_CONCURRENT],
  [`backlog notices = ${backlogNotices} (must be exactly 1)`, backlogNotices === 1],
  [`dropped = ${JSON.stringify(dropped)} (must be ["A6","A7"])`, JSON.stringify(dropped) === '["A6","A7"]'],
  [`max starts in any ${WINDOW_MS}ms window = ${maxInWindow} (must be <= ${RPM})`, maxInWindow <= RPM],
];

console.log("\nResults:");
for (const [label, ok] of checks) console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
const allOk = checks.every(([, ok]) => ok);
console.log(allOk ? "\nALL CHECKS PASSED" : "\nSOME CHECKS FAILED");
process.exit(allOk ? 0 : 1);
