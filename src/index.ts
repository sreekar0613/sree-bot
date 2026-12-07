import { Spectrum } from "spectrum-ts";
import { terminal } from "spectrum-ts/providers/terminal";
import { handleMessage } from "./agent";

// Spectrum() is async: it resolves once the providers are connected.
const app = await Spectrum({
  providers: [terminal.config()],
});

for await (const [space, message] of app.messages) {
  if (message.content.type !== "text") continue;

  try {
    const reply = await handleMessage(message.content.text, space.id);
    await space.send(reply);
  } catch (err) {
    console.error("Failed to handle message:", err);
  }
}
