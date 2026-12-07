// Provider-neutral shapes shared by the agent, memory and the LLM module.

export type Role = "user" | "model";

export interface ChatTurn {
  role: Role;
  text: string;
}

/** ok=false means the model gave nothing usable and `text` is the fallback reply. */
export interface ReplyResult {
  text: string;
  ok: boolean;
}
