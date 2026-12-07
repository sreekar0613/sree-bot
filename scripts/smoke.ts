import { handleMessage } from "../src/agent";

const start = performance.now();
const reply = await handleMessage("Say hi in five words.", "smoke-test");
const latencyMs = Math.round(performance.now() - start);

console.log(`reply:   ${reply}`);
console.log(`latency: ${latencyMs} ms`);
