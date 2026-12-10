import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  defaultAttachmentsDir, defaultDecisionsDir, imageSentence, inFlight, sendWake, UUID, validateImages, validateSocket, writeAttachments,
  type ImageInput,
} from "./decision-sender";
import { isReportCard, type PlanCard, type ReportCard, type SessionView } from "./session-types";

export const MODELS = ["sonnet", "opus", "fable"] as const;
export type Model = (typeof MODELS)[number];
export type PlanAction = "go" | "manual" | "revise" | "skip";

/** What the renderer may send. Main finds each Card by id in its own Session view; no path comes from here. */
export type PlanDecisionRequest = {
  sessionId: string;
  /** One id, or several for a multi-select go (plain go only). */
  cardIds: string[];
  action: PlanAction;
  /** go only: the card's own model is used when absent. */
  model?: Model;
  /** revise only. */
  text?: string | null;
  images?: ImageInput[];
  /** Overrides of Open questions; every other question takes its recommended answer. */
  overrides?: { cardId: string; question: string; answer: string }[];
};

export type PlanSendResult =
  | { status: "sent" | "held"; recordPaths: string[] }
  /** The grammar line (e.g. `go CLIENTS-101 opus`): the UI offers it as Copy reply and open Warp. */
  | { status: "unreachable"; recordPaths: string[]; replyText: string }
  | { status: "stale" | "in-flight" };

export type WorkListRecord = {
  kind: "work-list";
  sessionId: string;
  list: string;
  id: string;
  cardPath: string;
  cardSha256: string;
  decision: "go" | "revise" | "skip" | "post" | "fix";
  model: Model | null;
  route: "manual" | null;
  answers: { question: string; answer: string }[];
  text: string | null;
  images: string[];
  at: string;
};

export type WakeItem = Pick<WorkListRecord, "id" | "decision" | "model" | "route" | "text" | "answers">;

/** The skill's own reply grammar: `go A, B` · `go A opus` · `go A manual` · `revise A: note` · `skip A`. */
export function replyLine(items: WakeItem[]): string {
  const first = items[0];
  if (first.decision === "revise") return `revise ${first.id}: ${first.text}`;
  if (first.decision === "skip") return `skip ${first.id}`;
  return `go ${items.map((i) => i.id).join(", ")}${first.model ? ` ${first.model}` : ""}${first.route === "manual" ? " manual" : ""}`;
}

/** Grammar line + record path(s) + numbered answer lines + image line. Pure. */
export function planWakeMessage(items: WakeItem[], recordPaths: string[], images: string[] = []): string {
  const many = items.length > 1;
  const answers = items.flatMap((i) => i.answers.map((a) => `${many ? `${i.id}: ` : ""}${a.question} → ${a.answer}`));
  const lines = answers.map((a, n) => `\n${n + 1}. ${a}`).join("");
  const img = images.length ? "\n" + imageSentence(images).trim() : "";
  return `${replyLine(items)} — Claude Center: Decision record${many ? "s" : ""} ${recordPaths.join(", ")}.${lines}${img}`;
}

/** Hash of the file now; null when it is gone or unreadable (the Card is then stale). */
const sha = (path: string): string | null => {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
};
const ready = (status: string): boolean => status === "idle" || status === "shell"; // anything else, even unknown, is busy
const SAFE_ID = /^[\w#-][\w.#-]*$/; // a task ID names the record file: no "/", no leading "."
const MAX_TEXT = 65536;

async function writeWorkListRecord(dir: string, r: WorkListRecord): Promise<string> {
  if (!SAFE_ID.test(r.id) || r.id.includes("..")) throw new Error(`unsafe task ID ${JSON.stringify(r.id)}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `wl-${basename(r.list)}-${r.id}-${Date.now()}.json`);
  await writeFile(`${path}.tmp`, JSON.stringify(r, null, 2), { mode: 0o600 });
  await rename(`${path}.tmp`, path); // temp + rename: the skill never reads half a file
  return path;
}

type Held = { sessionId: string; cardIds: string[]; text: string };
const held = new Map<string, Held>();

/** Card ids with a Wake message that waits for the Session to leave busy. */
export const heldCardIds = (): string[] => [...held.values()].flatMap((h) => h.cardIds);

/** Plan and Report cards whose Wake message went out. Dropped when the Card leaves the views (see releaseHeld). */
const sentIds = new Set<string>();
export const sentCardIds = (): string[] => [...sentIds];

/** The reply line of the last unreachable send, by Card id: main keeps it, so the renderer never supplies clipboard text. */
const unreachableReplies = new Map<string, string>();

/** The one line "Copy reply" may put on the clipboard for a Card; null for an unknown Card. Pure. */
export function copyLineFor(cardId: string, views: SessionView[], noLive: (PlanCard | ReportCard)[], replies: ReadonlyMap<string, string> = unreachableReplies): string | null {
  const none = noLive.find((c) => c.id === cardId);
  if (none) return isReportCard(none) ? `post ${none.taskId}` : `go ${none.taskId}`;
  return views.some((v) => [...v.planCards, ...v.reportCards].some((c) => c.id === cardId)) ? (replies.get(cardId) ?? null) : null;
}

async function deliver(view: SessionView, text: string): Promise<"sent" | "unreachable"> {
  if (view.messagingSocketPath === null) return "unreachable";
  try {
    validateSocket(view.messagingSocketPath);
  } catch {
    return "unreachable";
  }
  return sendWake(view.messagingSocketPath, text);
}

/**
 * Call with each new set of Session views: drop held messages whose Card is gone, send those whose Session left busy.
 * At most one message per Session per call, in hold order (Map order), under the Session's in-flight guard; the next
 * one goes on a later call, after the Session has taken the first.
 * shortcut: a release send that fails only logs (the record stays, the skill finds it); surface it in the UI if seen.
 */
export function releaseHeld(views: SessionView[]): void {
  const present = new Set(views.flatMap((v) => [...v.planCards, ...v.reportCards].map((c) => c.id)));
  for (const id of sentIds) if (!present.has(id)) sentIds.delete(id);
  for (const id of unreachableReplies.keys()) if (!present.has(id)) unreachableReplies.delete(id);
  for (const [key, h] of held) {
    const view = views.find((v) => v.sessionId === h.sessionId);
    const live = new Set([...(view?.planCards ?? []), ...(view?.reportCards ?? [])].map((c) => c.id));
    if (!view || !h.cardIds.every((id) => live.has(id))) {
      held.delete(key); // the record stays; the skill finds it at its next step
    } else if (ready(view.status) && !inFlight.has(view.sessionId)) {
      held.delete(key);
      inFlight.add(view.sessionId);
      void deliver(view, h.text)
        .then((s) => (s === "unreachable" ? console.warn("held Wake message not delivered", h.cardIds) : h.cardIds.forEach((id) => sentIds.add(id))))
        .finally(() => inFlight.delete(view.sessionId));
    }
  }
}

export async function sendPlanDecision(
  req: PlanDecisionRequest,
  views: SessionView[],
  dir: string = defaultDecisionsDir(),
  attachmentsDir: string = defaultAttachmentsDir(),
  /** Fresh Session views after the writes: the status can change while they run. */
  fresh: () => SessionView[] = () => views,
): Promise<PlanSendResult> {
  // Trust boundary: shape checks first, nothing written until all pass.
  if (typeof req?.sessionId !== "string" || !UUID.test(req.sessionId)) throw new Error("sessionId must be a UUID");
  if (!Array.isArray(req.cardIds) || req.cardIds.length === 0 || new Set(req.cardIds).size !== req.cardIds.length) {
    throw new Error("cardIds must be a non-empty list without duplicates");
  }
  if (!["go", "manual", "revise", "skip"].includes(req.action)) throw new Error("bad action");
  if (req.cardIds.length > 1 && (req.action !== "go" || req.model !== undefined)) throw new Error("a multi-select allows only a plain go");
  if (req.model !== undefined && (req.action !== "go" || !MODELS.includes(req.model))) throw new Error("model must be sonnet, opus, or fable, with go");
  const text = req.text ?? null;
  if (req.action === "revise") {
    if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > MAX_TEXT) throw new Error("revise needs text of at most 64 KB");
  } else if (text !== null) throw new Error("only revise has text");
  const images = validateImages(req.images);
  if (images.length > 0 && req.action !== "revise") throw new Error("only revise has images");
  const overrides = req.overrides ?? [];
  if (!Array.isArray(overrides) || !overrides.every((o) => [o?.cardId, o?.question, o?.answer].every((x) => typeof x === "string"))) {
    throw new Error("overrides must be {cardId, question, answer} strings");
  }
  if (overrides.some((o) => Buffer.byteLength(o.answer) > MAX_TEXT)) throw new Error("an override answer is over 64 KB");

  // Stale or unknown Card: refused, nothing written. The file is hashed again, not only compared by id.
  const view = views.find((v) => v.sessionId === req.sessionId);
  const cards = req.cardIds.map((id) => view?.planCards.find((c) => c.id === id));
  if (!view || cards.some((c) => !c || sha(c.planPath) !== c.sha256 || c.sha256 !== c.id.split(":").pop())) return { status: "stale" };
  const planCards = cards as PlanCard[];

  const answersOf = (c: PlanCard): { question: string; answer: string }[] =>
    req.action !== "go" ? [] : c.openQuestions.map((q) => {
      const o = overrides.find((x) => x.cardId === c.id && x.question === q.question && x.answer.trim());
      const answer = o?.answer ?? q.recommended;
      if (answer === null) throw new Error("a go must answer every question that has no recommended answer");
      return { question: q.question, answer };
    });
  const items: WakeItem[] = planCards.map((c) => ({
    id: c.taskId,
    decision: req.action === "revise" ? "revise" : req.action === "skip" ? "skip" : "go",
    model: req.model ?? null,
    route: req.action === "manual" ? "manual" : null,
    text,
    answers: answersOf(c),
  }));

  // A Card whose earlier Decision still waits to be sent takes no second one (go then skip would both arrive).
  if (inFlight.has(view.sessionId) || req.cardIds.some((id) => heldCardIds().includes(id))) return { status: "in-flight" };
  inFlight.add(view.sessionId);
  try {
    const paths = await writeAttachments(attachmentsDir, view.sessionId, images);
    const at = new Date().toISOString();
    const recordPaths: string[] = [];
    for (const [n, c] of planCards.entries()) {
      const { id, decision, model, route, answers } = items[n];
      recordPaths.push(await writeWorkListRecord(dir, {
        kind: "work-list", sessionId: view.sessionId, list: dirname(c.planPath), id, cardPath: c.planPath, cardSha256: c.sha256,
        decision, model, route, answers, text, images: paths, at,
      }));
    }
    const message = planWakeMessage(items, recordPaths, paths);
    // Status now, not at the start: a Session that went idle during the writes may emit no new views to release a hold.
    // No await between this read and held.set, so releaseHeld cannot run in between.
    const statusNow = fresh().find((v) => v.sessionId === view.sessionId)?.status ?? view.status;
    if (!ready(statusNow)) {
      held.set(randomUUID(), { sessionId: view.sessionId, cardIds: req.cardIds, text: message });
      return { status: "held", recordPaths };
    }
    const status = await deliver(view, message);
    if (status === "sent") {
      req.cardIds.forEach((id) => sentIds.add(id));
      return { status, recordPaths };
    }
    const replyText = replyLine(items);
    req.cardIds.forEach((id) => unreachableReplies.set(id, replyText));
    return { status, recordPaths, replyText };
  } finally {
    inFlight.delete(view.sessionId);
  }
}

/** What the renderer may send for a Report card. Main finds the Card by id in its own Session view; no path comes from here. */
export type ReportDecisionRequest = {
  sessionId: string;
  cardId: string;
  action: "post" | "fix";
  /** post: the edits (absent = post as written). fix: the note (required). */
  text?: string | null;
};

/** The skill's own reply grammar for a Report card: `post A` · `post A: edits` · `fix PR A: note`. Pure. */
export const reportReplyLine = (id: string, action: "post" | "fix", text: string | null): string =>
  action === "fix" ? `fix PR ${id}: ${text}` : text ? `post ${id}: ${text}` : `post ${id}`;

export async function sendReportDecision(
  req: ReportDecisionRequest,
  views: SessionView[],
  dir: string = defaultDecisionsDir(),
  fresh: () => SessionView[] = () => views,
): Promise<PlanSendResult> {
  if (typeof req?.sessionId !== "string" || !UUID.test(req.sessionId)) throw new Error("sessionId must be a UUID");
  if (typeof req.cardId !== "string") throw new Error("cardId must be a string");
  if (req.action !== "post" && req.action !== "fix") throw new Error("bad action");
  const text = req.text ?? null;
  if (text !== null && (typeof text !== "string" || Buffer.byteLength(text) > MAX_TEXT)) throw new Error("text must be a string of at most 64 KB");
  if (req.action === "fix" && !text?.trim()) throw new Error("fix needs text of at most 64 KB");
  const sendText = text?.trim() ? text : null; // a blank post is a plain post

  const view = views.find((v) => v.sessionId === req.sessionId);
  const c = view?.reportCards.find((x) => x.id === req.cardId);
  if (!view || !c || sha(c.reportPath) !== c.sha256 || c.sha256 !== c.id.split(":").pop()) return { status: "stale" };

  if (inFlight.has(view.sessionId) || heldCardIds().includes(c.id)) return { status: "in-flight" };
  inFlight.add(view.sessionId);
  try {
    const recordPath = await writeWorkListRecord(dir, {
      kind: "work-list", sessionId: view.sessionId, list: dirname(c.reportPath), id: c.taskId, cardPath: c.reportPath, cardSha256: c.sha256,
      decision: req.action, model: null, route: null, answers: [], text: sendText, images: [], at: new Date().toISOString(),
    });
    const replyText = reportReplyLine(c.taskId, req.action, sendText);
    const message = `${replyText} — Claude Center: Decision record ${recordPath}.`;
    const statusNow = fresh().find((v) => v.sessionId === view.sessionId)?.status ?? view.status; // see sendPlanDecision
    if (!ready(statusNow)) {
      held.set(randomUUID(), { sessionId: view.sessionId, cardIds: [c.id], text: message });
      return { status: "held", recordPaths: [recordPath] };
    }
    const status = await deliver(view, message);
    if (status === "sent") {
      sentIds.add(c.id);
      return { status, recordPaths: [recordPath] };
    }
    unreachableReplies.set(c.id, replyText);
    return { status, recordPaths: [recordPath], replyText };
  } finally {
    inFlight.delete(view.sessionId);
  }
}
