import { createConnection } from "node:net";
import { statSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { SessionView } from "./session-types";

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
  /** null = the Session has no Inbox socket: write the record, report unreachable. */
  socketPath: string | null;
}

/** What the renderer may send. Main takes planPath and the socket from its own Session view. */
export type DecisionRequest = Pick<DecisionRecord, "sessionId" | "decision" | "planSha256" | "overrides" | "text">;

export type Delivered = { status: "sent" | "unreachable"; recordPath: string };
/** "in-flight" = a send for this Session is still running; the second one is refused. */
export type SendResult = Delivered | { status: "not-waiting" | "plan-changed" | "in-flight" };

/** What the renderer may send for an Ask to a Turn end. Main takes the socket from its own Session view. */
export type TurnAsk = { sessionId: string; text: string };
export type AskResult = { status: "sent" | "unreachable" } | { status: "not-waiting" | "in-flight" };

export const defaultDecisionsDir = (): string => join(homedir(), ".claude-center", "decisions");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/; // lowercase only: the gate compares with ===

/** The renderer is a trust boundary: the sessionId goes into a file name. */
function validate(r: Omit<DecisionRecord, "at">): void {
  if (!UUID.test(r.sessionId)) throw new Error("sessionId must be a UUID");
  if (!["go", "ask", "modify"].includes(r.decision)) throw new Error("bad decision");
  if (!SHA256_HEX.test(r.planSha256)) throw new Error("planSha256 must be 64 hex characters");
  if (r.decision !== "go" && !r.text?.trim()) throw new Error("text is required for ask and modify");
  const plans = join(homedir(), ".claude", "plans") + "/";
  if (!isAbsolute(r.planPath) || resolve(r.planPath) !== r.planPath || !r.planPath.startsWith(plans) || !r.planPath.endsWith(".md")) {
    throw new Error("planPath must be an absolute .md path under ~/.claude/plans");
  }
  if (!Array.isArray(r.overrides) || !r.overrides.every((o) => typeof o?.question === "string" && typeof o?.answer === "string")) {
    throw new Error("overrides must be {question, answer} strings");
  }
  if (r.text !== null && (typeof r.text !== "string" || Buffer.byteLength(r.text) > 65536)) {
    throw new Error("text must be a string of at most 64 KB");
  }
  if (Buffer.byteLength(JSON.stringify(r.overrides)) > 65536) throw new Error("overrides must be at most 64 KB");
}

function validateSocket(p: string): void {
  if (!isAbsolute(p)) throw new Error("socketPath must be absolute");
  const st = statSync(p); // throws if missing
  if (!st.isSocket() || st.uid !== process.getuid?.()) throw new Error("socketPath must be a socket you own");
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
): Promise<Delivered> {
  if (input.socketPath !== null) validateSocket(input.socketPath); // before any write
  // Named fields only: extra keys from the renderer must not reach the record.
  const recordPath = await writeDecisionRecord(dir, {
    sessionId: input.sessionId,
    planPath: input.planPath,
    planSha256: input.planSha256,
    decision: input.decision,
    overrides: input.overrides.map(({ question, answer }) => ({ question, answer })),
    text: input.text,
    at: new Date().toISOString(),
  });
  // "sent" means flushed to the socket, not read by Claude.
  const status =
    input.socketPath === null ? "unreachable" : await sendWake(input.socketPath, wakeMessage(input.decision, recordPath, input.planPath));
  return { status, recordPath };
}

export const turnWakeMessage = (text: string): string => `Claude Center: a message from Jeremy: ${text}`;

const inFlight = new Set<string>(); // shared by Decisions and Asks: one send per Session at a time

/** The IPC entry: trust only the Session view main just read, never renderer paths. Refusals write nothing. */
export async function sendForSession(
  req: DecisionRequest,
  views: SessionView[],
  dir: string = defaultDecisionsDir(),
): Promise<SendResult> {
  const view = views.find((v) => v.sessionId === req?.sessionId);
  if (!view?.gateStop || !view.plan) return { status: "not-waiting" };
  // Same listSessions() read as the stop check, so no second file read; the gate checks the hash again.
  if (req.planSha256 !== view.plan.sha256) return { status: "plan-changed" };
  // Approval rules are checked here too: the renderer is not trusted to enforce them.
  if (req.decision === "go") {
    if (req.text !== null) throw new Error("a go has no text");
    const answered = (q: string) => req.overrides?.some?.((o) => o?.question === q && typeof o.answer === "string" && !!o.answer.trim());
    if (view.plan.openQuestions.some((q) => q.recommended === null && !answered(q.question))) {
      throw new Error("a go must answer every question that has no recommended answer");
    }
  }
  if (inFlight.has(view.sessionId)) return { status: "in-flight" };
  inFlight.add(view.sessionId); // synchronous with the check: a second IPC call sees it
  try {
    return await sendDecision(
      {
        sessionId: req.sessionId,
        decision: req.decision,
        planSha256: req.planSha256,
        overrides: req.overrides,
        text: req.text,
        planPath: view.planPath,
        socketPath: view.messagingSocketPath,
      },
      dir,
    );
  } finally {
    inFlight.delete(view.sessionId);
  }
}

/** The IPC entry for an Ask to a Turn end. Writes no Decision record; the text goes inline in the Wake message. */
export async function askSession(req: TurnAsk, views: SessionView[]): Promise<AskResult> {
  if (typeof req?.sessionId !== "string" || !UUID.test(req.sessionId)) throw new Error("sessionId must be a UUID");
  if (typeof req.text !== "string" || !req.text.trim() || Buffer.byteLength(req.text) > 65536) {
    throw new Error("text must be a non-blank string of at most 64 KB");
  }
  const view = views.find((v) => v.sessionId === req.sessionId);
  // Only a Turn end waits for an Ask. lastMessage is null for a busy Session, a new Session, and a Gate stop
  // (a Gate stop must go through a Decision: the gate needs the record).
  if (!view || view.lastMessage === null) return { status: "not-waiting" };
  if (inFlight.has(view.sessionId)) return { status: "in-flight" };
  inFlight.add(view.sessionId);
  try {
    if (view.messagingSocketPath === null) return { status: "unreachable" };
    validateSocket(view.messagingSocketPath);
    return { status: await sendWake(view.messagingSocketPath, turnWakeMessage(req.text)) };
  } finally {
    inFlight.delete(view.sessionId);
  }
}
