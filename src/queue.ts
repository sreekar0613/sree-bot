// Request scheduling: per-chat FIFO, a global concurrency cap, a requests-per-minute
// limiter and a per-chat backlog cap. No dependency on config, so tests can build
// a queue with their own limits.
import { errorFields, log } from "./log";

export const BACKLOG_MESSAGE = "Slow down, I'm still catching up 😅";

export type Task = () => Promise<void>;
/** Sends a plain message to the chat. Used only for the backlog notice. */
export type Notify = (text: string) => Promise<void>;

export interface QueueOptions {
  /** Max tasks running at once across all chats. */
  maxConcurrent: number;
  /** Max task starts per window (requests per minute with the default window). */
  rpm: number;
  /** Max accepted-but-unfinished messages per chat, the running one included. Default 5. */
  maxPendingPerChat?: number;
  /** Limiter window. Default 60 000 ms; only tests should change it. */
  windowMs?: number;
}

export interface QueueStats {
  /** Tasks currently running. */
  inFlight: number;
  /** Tasks waiting to start, across all chats. */
  queuedTotal: number;
  /** Waiting tasks per chat (chats with none are omitted). */
  queuedByChat: Record<string, number>;
}

export interface Queue {
  enqueue(chatId: string, task: Task, notify?: Notify): void;
  stats(): QueueStats;
}

interface ChatState {
  waiting: Task[];
  running: boolean;
  backlogNotified: boolean;
}

export function createQueue(options: QueueOptions): Queue {
  const { maxConcurrent, rpm } = options;
  const maxPendingPerChat = options.maxPendingPerChat ?? 5;
  const windowMs = options.windowMs ?? 60_000;

  const chats = new Map<string, ChatState>();
  // Chats whose next task may start now, in the order they became ready (fair round-robin).
  const ready: string[] = [];
  let inFlight = 0;

  // Rate limiter: a token bucket of `rpm` tokens where each spent token comes back
  // exactly one window after it was spent. Unlike a continuously refilling bucket,
  // this never allows more than `rpm` starts in any rolling window.
  const spent: number[] = [];
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;

  /** Takes a token and returns 0, or returns how many ms until one comes back. */
  function takeToken(now: number): number {
    while (spent.length > 0 && now - spent[0]! >= windowMs) spent.shift();
    if (spent.length < rpm) {
      spent.push(now);
      return 0;
    }
    return spent[0]! + windowMs - now;
  }

  function pump(): void {
    while (inFlight < maxConcurrent && ready.length > 0) {
      const waitMs = takeToken(Date.now());
      if (waitMs > 0) {
        wakeTimer ??= setTimeout(() => {
          wakeTimer = undefined;
          pump();
        }, waitMs);
        return;
      }
      const chatId = ready.shift()!;
      const chat = chats.get(chatId)!;
      const task = chat.waiting.shift()!;
      chat.running = true;
      inFlight++;
      void run(chatId, chat, task);
    }
  }

  async function run(chatId: string, chat: ChatState, task: Task): Promise<void> {
    try {
      await task();
    } catch (err) {
      log.error("queue_task_failed", { chat: chatId, ...errorFields(err) });
    } finally {
      inFlight--;
      chat.running = false;
      if (chat.waiting.length > 0) {
        ready.push(chatId);
      } else {
        // Backlog fully drained: forget the chat, which also re-arms the backlog notice.
        chats.delete(chatId);
      }
      pump();
    }
  }

  function enqueue(chatId: string, task: Task, notify?: Notify): void {
    let chat = chats.get(chatId);
    if (!chat) {
      chat = { waiting: [], running: false, backlogNotified: false };
      chats.set(chatId, chat);
    }

    const pending = chat.waiting.length + (chat.running ? 1 : 0);
    if (pending >= maxPendingPerChat) {
      if (!chat.backlogNotified && notify) {
        chat.backlogNotified = true;
        Promise.resolve()
          .then(() => notify(BACKLOG_MESSAGE))
          .catch((err) => log.error("backlog_notice_failed", { chat: chatId, ...errorFields(err) }));
      }
      log.info("message_dropped", { chat: chatId, reason: "backlog", pending });
      return;
    }

    chat.waiting.push(task);
    // A chat sits in `ready` only while it is idle and has work.
    if (!chat.running && chat.waiting.length === 1) ready.push(chatId);
    pump();
  }

  function stats(): QueueStats {
    const queuedByChat: Record<string, number> = {};
    let queuedTotal = 0;
    for (const [chatId, chat] of chats) {
      if (chat.waiting.length === 0) continue;
      queuedByChat[chatId] = chat.waiting.length;
      queuedTotal += chat.waiting.length;
    }
    return { inFlight, queuedTotal, queuedByChat };
  }

  return { enqueue, stats };
}
