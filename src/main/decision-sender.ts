import { createConnection } from "node:net";
import { statSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { blockCardId } from "./block-card";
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
  /** Absolute paths of the Attachments, in paste order. */
  images: string[];
  at: string;
}

/** A pasted image as the renderer sends it. Main checks the bytes; the type is only a claim. */
export type ImageInput = { type: "image/png" | "image/jpeg"; bytes: Uint8Array };

export interface DecisionInput extends Omit<DecisionRecord, "at" | "images"> {
  /** null = the Session has no Inbox socket: write the record, report unreachable. */
  socketPath: string | null;
  images?: ImageInput[];
}

/** What the renderer may send. Main takes planPath and the socket from its own Session view. */
export type DecisionRequest = Pick<DecisionRecord, "sessionId" | "decision" | "planSha256" | "overrides" | "text"> & { images?: ImageInput[] };

export type Delivered = { status: "sent" | "unreachable"; recordPath: string };
/** "in-flight" = a send for this Session is still running; the second one is refused. */
export type SendResult = Delivered | { status: "not-waiting" | "plan-changed" | "in-flight" };

/** What the renderer may send for an Ask to a Turn end. Main takes the socket from its own Session view. */
export type TurnAsk = { sessionId: string; text: string; images?: ImageInput[] };
export type AskResult = { status: "sent" | "unreachable" } | { status: "not-waiting" | "in-flight" };

export const defaultDecisionsDir = (): string => join(homedir(), ".claude-center", "decisions");
export const defaultAttachmentsDir = (): string => join(homedir(), ".claude-center", "attachments");

export const MAX_IMAGES = 5;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // the Claude image limit
const MAGIC: Record<ImageInput["type"], { bytes: number[]; ext: string }> = {
  "image/png": { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ext: "png" },
  "image/jpeg": { bytes: [0xff, 0xd8, 0xff], ext: "jpg" },
};

/** The renderer is a trust boundary: check count, size, and that the bytes are the claimed type. */
export function validateImages(images: unknown): ImageInput[] {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.length > MAX_IMAGES) throw new Error(`images must be an array of at most ${MAX_IMAGES}`);
  for (const img of images) {
    const magic = Object.hasOwn(MAGIC, img?.type) ? MAGIC[img.type as ImageInput["type"]].bytes : null;
    if (!magic) throw new Error("an image must be PNG or JPEG");
    const b = img.bytes;
    if (!(b instanceof Uint8Array) || b.length === 0 || b.length > MAX_IMAGE_BYTES) throw new Error("an image must be 1 byte to 5 MB");
    if (!magic.every((m, i) => b[i] === m)) throw new Error("the image bytes do not match its type");
  }
  return images.map(({ type, bytes }) => ({ type, bytes })); // named fields only
}

/** Temp file + rename for each image. Call only after every check passed. Returns the absolute paths. */
export async function writeAttachments(dir: string, sessionId: string, images: ImageInput[]): Promise<string[]> {
  if (images.length === 0) return [];
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700); // mkdir does not change the mode of a folder that exists
  const at = Date.now();
  return Promise.all(
    images.map(async ({ type, bytes }, n) => {
      const path = join(dir, `${sessionId}-${at}-${n + 1}.${MAGIC[type].ext}`);
      await writeFile(`${path}.tmp`, bytes, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
      return path;
    }),
  );
}

/** Delete Attachments older than maxAgeMs. Errors are logged, never thrown: this runs at app start. */
export async function pruneAttachments(dir: string = defaultAttachmentsDir(), maxAgeMs = 7 * 24 * 3600_000, now = Date.now()): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn("prune attachments failed", e);
    return;
  }
  for (const name of names) {
    const p = join(dir, name);
    try {
      if (now - (await lstat(p)).mtimeMs > maxAgeMs) await unlink(p); // lstat: a link is pruned, never followed
    } catch (e) {
      console.warn("prune attachment failed", p, e);
    }
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/; // lowercase only: the gate compares with ===

/** The renderer is a trust boundary: the sessionId goes into a file name. */
function validate(r: Omit<DecisionRecord, "at" | "images">): void {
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

export function validateSocket(p: string): void {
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

/** Empty with no images, so a Wake message without images keeps its text. */
export const imageSentence = (images: string[]): string =>
  images.length === 0 ? "" : ` It has ${images.length} image${images.length === 1 ? "" : "s"} from Jeremy: ${images.join(", ")}. Read each one.`;

export function wakeMessage(decision: DecisionKind, recordPath: string, planPath: string, images: string[] = []): string {
  const head = `Claude Center: Decision record ${recordPath} holds`;
  if (decision === "go") {
    return `${head} Jeremy's go for ${planPath}. Read it, apply any overrides, and continue the plan.`;
  }
  if (decision === "ask") {
    return `${head} a question from Jeremy about ${planPath}. Read it and answer. Do not change the plan.${imageSentence(images)}`;
  }
  return `${head} changes from Jeremy for ${planPath}. Read it, revise the plan, and stop at the gate again.${imageSentence(images)}`;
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
  attachmentsDir: string = defaultAttachmentsDir(),
): Promise<Delivered> {
  // Every check before any write.
  if (input.socketPath !== null) validateSocket(input.socketPath);
  const images = validateImages(input.images);
  if (input.decision === "go" && images.length > 0) throw new Error("a go has no images");
  // Named fields only: extra keys from the renderer must not reach the record.
  const fields = {
    sessionId: input.sessionId,
    planPath: input.planPath,
    planSha256: input.planSha256,
    decision: input.decision,
    overrides: input.overrides.map(({ question, answer }) => ({ question, answer })),
    text: input.text,
  };
  validate(fields);
  const paths = await writeAttachments(attachmentsDir, input.sessionId, images);
  const recordPath = await writeDecisionRecord(dir, { ...fields, images: paths, at: new Date().toISOString() });
  // "sent" means flushed to the socket, not read by Claude.
  const status =
    input.socketPath === null ? "unreachable" : await sendWake(input.socketPath, wakeMessage(input.decision, recordPath, input.planPath, paths));
  return { status, recordPath };
}

export const turnWakeMessage = (text: string, images: string[] = []): string =>
  `Claude Center: a message from Jeremy: ${text}${images.length ? "\n\n" + imageSentence(images).trim() : ""}`;

export const inFlight = new Set<string>(); // shared by Decisions and Asks: one send per Session at a time

/** The IPC entry: trust only the Session view main just read, never renderer paths. Refusals write nothing. */
export async function sendForSession(
  req: DecisionRequest,
  views: SessionView[],
  dir: string = defaultDecisionsDir(),
  attachmentsDir: string = defaultAttachmentsDir(),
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
        images: req.images,
        planPath: view.planPath,
        socketPath: view.messagingSocketPath,
      },
      dir,
      attachmentsDir,
    );
  } finally {
    inFlight.delete(view.sessionId);
  }
}

/** The IPC entry for an Ask to a Turn end. Writes no Decision record; the text and image paths go inline in the Wake message. */
export async function askSession(req: TurnAsk, views: SessionView[], attachmentsDir: string = defaultAttachmentsDir()): Promise<AskResult> {
  if (typeof req?.sessionId !== "string" || !UUID.test(req.sessionId)) throw new Error("sessionId must be a UUID");
  if (typeof req.text !== "string" || !req.text.trim() || Buffer.byteLength(req.text) > 65536) {
    throw new Error("text must be a non-blank string of at most 64 KB");
  }
  const images = validateImages(req.images);
  const view = views.find((v) => v.sessionId === req.sessionId);
  // Only a Turn end waits for an Ask. lastMessage is null for a busy Session, a new Session, and a Gate stop
  // (a Gate stop must go through a Decision: the gate needs the record).
  if (!view || view.lastMessage === null) return { status: "not-waiting" };
  if (inFlight.has(view.sessionId)) return { status: "in-flight" };
  inFlight.add(view.sessionId);
  try {
    if (view.messagingSocketPath === null) return { status: "unreachable" };
    validateSocket(view.messagingSocketPath);
    const paths = await writeAttachments(attachmentsDir, view.sessionId, images);
    const status = await sendWake(view.messagingSocketPath, turnWakeMessage(req.text, paths));
    // No record points at them, so a retry would leave them as orphans.
    if (status === "unreachable") await Promise.all(paths.map((p) => unlink(p).catch((e) => console.warn("delete attachment failed", p, e))));
    return { status };
  } finally {
    inFlight.delete(view.sessionId);
  }
}

/** What the renderer may send for a Block card: only ids and answers. Main takes every question from its own Session view. */
export type BlockAnswers = {
  sessionId: string;
  /** `block:<sessionId>:<message uuid>`; a newer message makes it stale. */
  cardId: string;
  answers: { decisionId: string; answer: string }[];
  images?: ImageInput[];
};
export type BlockResult = { status: "sent" | "unreachable" } | { status: "stale" | "not-waiting" | "in-flight" };

/** Question → answer pairs in block order. Every Open decision needs exactly one non-blank answer. Pure; throws on a bad shape. */
export function blockLines(decisions: { id: string; question: string }[], answers: BlockAnswers["answers"]): { question: string; answer: string }[] {
  if (!Array.isArray(answers) || !answers.every((a) => typeof a?.decisionId === "string" && typeof a.answer === "string")) {
    throw new Error("answers must be {decisionId, answer} strings");
  }
  if (answers.length !== decisions.length || new Set(answers.map((a) => a.decisionId)).size !== answers.length) {
    throw new Error("a Block card needs one answer for each Open decision");
  }
  return decisions.map((d) => {
    const a = answers.find((x) => x.decisionId === d.id)?.answer.trim();
    if (!a || Buffer.byteLength(a) > 65536) throw new Error("each answer must be non-blank and at most 64 KB");
    return { question: d.question, answer: a };
  });
}

/** Spec `decision-sender`: one line, then a numbered line per Open decision, then the record line, then the image line. Pure. */
export const blockWakeMessage = (lines: { question: string; answer: string }[], images: string[] = [], recordPath?: string): string =>
  `Claude Center: Jeremy answered your open decisions.${lines.map((l, n) => `\n${n + 1}. ${l.question} → ${l.answer}`).join("")}` +
  `${recordPath ? `\nDecision record: ${recordPath}` : ""}${images.length ? "\n" + imageSentence(images).trim() : ""}`;

/** Field names match the `block` mode of ~/.claude/hooks/decision-record-check.mjs. Do not rename them. */
export interface BlockRecord {
  kind: "block";
  sessionId: string;
  cardId: string;
  lines: { question: string; answer: string }[];
  images: string[];
  at: string;
}

/** `block-` prefix: the Gate stop reader reads `<sessionId>-*` and the work-list check reads `wl-*`, so neither sees it. Temp file + rename. */
export async function writeBlockRecord(dir: string, record: BlockRecord): Promise<string> {
  if (!UUID.test(record.sessionId)) throw new Error("sessionId must be a UUID");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `block-${record.sessionId}-${Date.now()}.json`);
  await writeFile(`${path}.tmp`, JSON.stringify(record, null, 2), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
  return path;
}

/** The IPC entry for a Block card. Writes a block Decision record, then the Wake message names it. Same guards as askSession. */
export async function answerBlock(
  req: BlockAnswers,
  views: SessionView[],
  attachmentsDir: string = defaultAttachmentsDir(),
  decisionsDir: string = defaultDecisionsDir(),
): Promise<BlockResult> {
  if (typeof req?.sessionId !== "string" || !UUID.test(req.sessionId)) throw new Error("sessionId must be a UUID");
  const images = validateImages(req.images);
  const view = views.find((v) => v.sessionId === req.sessionId);
  if (!view || view.openDecisions.length === 0) return { status: "not-waiting" };
  if (req.cardId !== blockCardId(view.openDecisions)) return { status: "stale" }; // a newer message: its lines are not the ones answered
  const lines = blockLines(view.openDecisions, req.answers);
  if (inFlight.has(view.sessionId)) return { status: "in-flight" };
  inFlight.add(view.sessionId);
  try {
    if (view.messagingSocketPath === null) return { status: "unreachable" };
    validateSocket(view.messagingSocketPath);
    const paths = await writeAttachments(attachmentsDir, view.sessionId, images);
    const record = await writeBlockRecord(decisionsDir, { kind: "block", sessionId: view.sessionId, cardId: req.cardId, lines, images: paths, at: new Date().toISOString() });
    const status = await sendWake(view.messagingSocketPath, blockWakeMessage(lines, paths, record));
    // Not delivered: drop the record too, so a later Wake message cannot pick up answers Jeremy never saw arrive.
    if (status === "unreachable") await Promise.all([...paths, record].map((p) => unlink(p).catch((e) => console.warn("delete after unreachable failed", p, e))));
    return { status };
  } finally {
    inFlight.delete(view.sessionId);
  }
}
