import { Spectrum, type Content, type Space } from "spectrum-ts";
import { terminal } from "spectrum-ts/providers/terminal";
import { handleMessage } from "./agent";
import { config } from "./config";
import { closeDb } from "./db";
import { errorFields, log } from "./log";
import { createQueue } from "./queue";

const NON_TEXT_REPLY = "I can only read text for now.";
const SHUTDOWN_GRACE_MS = 10_000;
const STOP_TIMEOUT_MS = 3_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Inbound = { kind: "text"; text: string } | { kind: "media" } | { kind: "ignore" };

function classify(content: Content): Inbound {
  switch (content.type) {
    case "text":
      return { kind: "text", text: content.text };
    case "markdown":
      return { kind: "text", text: content.markdown };
    case "richlink": // a shared link: the URL is the text
      return { kind: "text", text: String(content.url) };
    case "reply": // a quoted reply wraps the real content
      return classify(content.content);
    case "attachment":
    case "voice":
    case "contact":
    case "poll":
    case "app":
    case "group":
      return { kind: "media" };
    default:
      // Signals, not messages: reactions, read receipts, typing, edits, unsends,
      // membership/rename/avatar events, effects, provider-specific custom events.
      return { kind: "ignore" };
  }
}

const queue = createQueue({ maxConcurrent: config.maxConcurrent, rpm: config.geminiRpm });
let app: Awaited<ReturnType<typeof Spectrum>> | undefined;
let shuttingDown = false;

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true; // the message loop now ignores everything new
  const before = queue.stats();
  log.info("shutdown_started", {
    reason,
    in_flight: before.inFlight,
    queued: before.queuedTotal,
    grace_ms: SHUTDOWN_GRACE_MS,
  });

  const deadline = Date.now() + SHUTDOWN_GRACE_MS;
  const busy = () => {
    const s = queue.stats();
    return s.inFlight > 0 || s.queuedTotal > 0;
  };
  while (busy() && Date.now() < deadline) await sleep(100);
  const { inFlight, queuedTotal } = queue.stats();
  log.info(busy() ? "shutdown_grace_expired" : "shutdown_drained", {
    in_flight: inFlight,
    queued: queuedTotal,
  });

  try {
    if (app) await Promise.race([app.stop(), sleep(STOP_TIMEOUT_MS)]);
  } catch (err) {
    log.warn("spectrum_stop_failed", errorFields(err));
  }
  closeDb();
  log.info("shutdown_complete", { exit_code: exitCode });
  process.exit(exitCode);
}

process.on("unhandledRejection", (reason) => {
  log.error("unhandled_rejection", errorFields(reason)); // logged, process keeps running
});
process.on("uncaughtException", (err) => {
  // State may be corrupt after an uncaught exception: log, drain, exit non-zero.
  log.error("uncaught_exception", errorFields(err));
  void shutdown("uncaughtException", 1);
});
process.on("SIGINT", () => void shutdown("SIGINT", 0));
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

async function sendSafely(space: Space, text: string, chatId: string): Promise<void> {
  try {
    await space.send(text);
  } catch (err) {
    log.error("send_failed", { chat: chatId, ...errorFields(err) });
  }
}

// Spectrum() is async: it resolves once the providers are connected.
app = await Spectrum({
  providers: [terminal.config()],
});
log.info("started", { model: config.geminiModel, max_concurrent: config.maxConcurrent });

// Never await a reply here: the loop hands each message to the queue and moves on.
for await (const [space, message] of app.messages) {
  if (shuttingDown) continue;

  const chatId = space.id;
  const inbound = classify(message.content);

  if (inbound.kind === "ignore") continue;
  if (inbound.kind === "media") {
    // No LLM call, so this skips the queue and its rate limiter.
    log.info("non_text_message", { chat: chatId, type: message.content.type });
    void sendSafely(space, NON_TEXT_REPLY, chatId);
    continue;
  }
  if (!inbound.text.trim()) continue;

  const text = inbound.text;
  queue.enqueue(
    chatId,
    async () => {
      const reply = await handleMessage(text, chatId);
      if (reply !== null) await sendSafely(space, reply, chatId);
    },
    (notice) => sendSafely(space, notice, chatId),
  );
}
