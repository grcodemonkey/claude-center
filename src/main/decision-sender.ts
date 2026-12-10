import { createConnection } from "node:net";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type DecisionKind = "go" | "ask" | "modify";

// Field names match hasGoRecord in ~/.claude/hooks/plan-gate.mjs. Do not rename them.
export interface DecisionRecord {
  sessionId: string;
  planPath: string;
  planSha256: string;
  decision: DecisionKind;
  overrides: { question: string; answer: string }[];
  text: string | null;
  at: string;
}

export interface DecisionInput extends Omit<DecisionRecord, "at"> {
  socketPath: string;
}

export interface SendResult {
  status: "sent" | "unreachable";
  recordPath: string;
}

export const defaultDecisionsDir = (): string => join(homedir(), ".claude-center", "decisions");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/; // lowercase only: the gate compares with ===

/** The renderer is a trust boundary: the sessionId goes into a file name. */
function validate(r: Omit<DecisionRecord, "at">): void {
  if (!UUID.test(r.sessionId)) throw new Error("sessionId must be a UUID");
  if (!["go", "ask", "modify"].includes(r.decision)) throw new Error("bad decision");
  if (!SHA256_HEX.test(r.planSha256)) throw new Error("planSha256 must be 64 hex characters");
  if (r.decision !== "go" && !r.text?.trim()) throw new Error("text is required for ask and modify");
}

/** Temp file + rename, so the gate never reads half a file. Returns the record path. */
export async function writeDecisionRecord(dir: string, record: DecisionRecord): Promise<string> {
  validate(record);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${record.sessionId}-${Date.now()}.json`);
  const tmp = `${path}.tmp`; // the gate skips names that do not end in .json
  await writeFile(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  await rename(tmp, path);
  return path;
}

export function wakeMessage(decision: DecisionKind, recordPath: string, planPath: string): string {
  const head = `Claude Center: Decision record ${recordPath} holds`;
  if (decision === "go") {
    return `${head} Jeremy's go for ${planPath}. Read it, apply any overrides, and continue the plan.`;
  }
  if (decision === "ask") {
    return `${head} a question from Jeremy about ${planPath}. Read it and answer. Do not change the plan.`;
  }
  return `${head} changes from Jeremy for ${planPath}. Read it, revise the plan, and stop at the gate again.`;
}

/** One line, then close. No auth line, no reply read. */
export function sendWake(socketPath: string, text: string): Promise<"sent" | "unreachable"> {
  return new Promise((resolve) => {
    const line = JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
    const socket = createConnection(socketPath);
    const done = (s: "sent" | "unreachable"): void => {
      socket.destroy();
      resolve(s);
    };
    socket.setTimeout(2000, () => done("unreachable"));
    socket.on("error", () => done("unreachable"));
    socket.on("connect", () => socket.end(line, () => done("sent")));
  });
}

export async function sendDecision(
  input: DecisionInput,
  dir: string = defaultDecisionsDir(),
): Promise<SendResult> {
  // Named fields only: extra keys from the renderer must not reach the record.
  const recordPath = await writeDecisionRecord(dir, {
    sessionId: input.sessionId,
    planPath: input.planPath,
    planSha256: input.planSha256,
    decision: input.decision,
    overrides: input.overrides,
    text: input.text,
    at: new Date().toISOString(),
  });
  // "sent" means flushed to the socket, not read by Claude.
  const status = await sendWake(input.socketPath, wakeMessage(input.decision, recordPath, input.planPath));
  return { status, recordPath };
}
