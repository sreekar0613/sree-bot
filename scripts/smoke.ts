import { handleMessage } from "../src/agent";
import { clearHistory } from "../src/memory";

const CHAT_ID = "smoke-test";
clearHistory(CHAT_ID); // start clean and leave no trace in memory

try {
  const start = performance.now();
  const reply = await handleMessage("Say hi in five words.", CHAT_ID);
  const latencyMs = Math.round(performance.now() - start);

  console.log(`reply:   ${reply ?? "(no reply)"}`);
  console.log(`latency: ${latencyMs} ms`);
} finally {
  clearHistory(CHAT_ID);
}
