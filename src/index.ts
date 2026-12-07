import { Spectrum } from "spectrum-ts";
import { terminal } from "spectrum-ts/providers/terminal";
import { handleMessage } from "./agent";
import { config } from "./config";
import { createQueue } from "./queue";

const queue = createQueue({ maxConcurrent: config.maxConcurrent, rpm: config.geminiRpm });

// Spectrum() is async: it resolves once the providers are connected.
const app = await Spectrum({
  providers: [terminal.config()],
});

// Never await a reply here: the loop hands each message to the queue and moves on.
for await (const [space, message] of app.messages) {
  if (message.content.type !== "text") continue;

  const text = message.content.text;
  const chatId = space.id;

  queue.enqueue(
    chatId,
    async () => {
      try {
        const reply = await handleMessage(text, chatId);
        await space.send(reply);
      } catch (err) {
        console.error(`[${new Date().toISOString()}] failed to reply (chat=${chatId}):`, err);
      }
    },
    async (notice) => {
      await space.send(notice);
    },
  );
}
