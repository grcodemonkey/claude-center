import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseDecisionsBlock } from "./decisions-block";
import { parseGatePlan, type ParsedGatePlan } from "./gate-plan";
import type { DecisionRecord } from "./decision-sender";
import { listWorkLists, noLiveSessionCards, planCardsFor, reportCardsFor, type WorkList } from "./work-list-reader";
import type { Session, SessionView } from "./session-types";

export type { Session, SessionView };

export type GatePlanFile = ParsedGatePlan & { path: string; mtimeMs: number; markdown: string };
// The app is stricter than the gate: the gate lets an old plan's approval words clear it, but the app shows a Gate
// stop only for a plan written after the last typed human turn. A Session with no typed turn is not a stop.
// Gate rules this reader does not copy: permission_mode "plan" (the registry has no mode), a sidechain last
// record (the gate allows it; we only count non-sidechain turns), and the transcript slug for non-BMP or very
// long paths (the slug rule is inferred; a wrong path reads as "unreadable", which is not a stop).

/** Parse one registry file. An unknown shape returns null (hidden and logged by the caller). */
export function parseSession(raw: unknown): Session | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || !Number.isInteger(r.pid) || (r.pid as number) <= 0 || typeof r.sessionId !== "string" || typeof r.cwd !== "string" || !r.cwd) return null;
  if (typeof r.status !== "string") return null;
  return {
    pid: r.pid as number,
    sessionId: r.sessionId,
    cwd: r.cwd,
    name: typeof r.name === "string" && r.name ? r.name : null,
    kind: typeof r.kind === "string" ? r.kind : "",
    status: r.status,
    statusSince: typeof r.statusUpdatedAt === "number" && Number.isFinite(r.statusUpdatedAt) ? r.statusUpdatedAt : null,
    messagingSocketPath: typeof r.messagingSocketPath === "string" ? r.messagingSocketPath : null,
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // EPERM = alive, not ours
  }
}

// copy of plan-gate.mjs planPathFor; test/gate-path.test.ts checks parity
export function gatePlanPath(cwd: string, home: string): string {
  const root = cwd.replace(/\/\.claude\/worktrees\/[^/]+\/?$/, "");
  return join(home, ".claude", "plans", `gate-${root.replace(/^\/+/, "").replace(/[/\\]/g, "-") || "root"}.md`);
}

export function transcriptPath(cwd: string, sessionId: string, home: string): string {
  return join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

/** Time of the last typed human turn, in ms; null = no typed turn. The outer null = unreadable transcript. */
type LastHuman = { lastHumanMs: number | null };
const lastHumanCache = new Map<string, { mtimeMs: number; size: number; result: LastHuman }>();

// Cached per path; the file is reread only when its mtime or size changes.
export function readLastHumanTurn(path: string): LastHuman | null {
  let text: string;
  let st;
  try {
    st = statSync(path);
    const hit = lastHumanCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;
    text = readFileSync(path, "utf8");
  } catch {
    lastHumanCache.delete(path);
    return null;
  }
  let lastHumanMs: number | null = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type !== "user" || rec.isSidechain === true || rec.origin?.kind !== "human") continue;
    const c = rec.message?.content;
    const t: string =
      typeof c === "string"
        ? c
        : Array.isArray(c)
          ? c.map((p: unknown) => (typeof p === "string" ? p : ((p as { text?: string })?.text ?? ""))).join(" ")
          : "";
    if (!t.trim()) continue;
    lastHumanMs = Math.max(lastHumanMs ?? 0, Date.parse(rec.timestamp) || 0);
  }
  const result = { lastHumanMs };
  lastHumanCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

const TAIL_BYTES = 256 * 1024;
const MESSAGE_CAP = 16 * 1024;
const TAIL_CAP = 64 * 1024;
/** text and uuid: the last message. since: every assistant text after the last typed human turn, oldest first. */
type LastMessage = { text: string; uuid: string; since: string[] };
const lastTextCache = new Map<string, { mtimeMs: number; size: number; result: LastMessage | null }>();

/**
 * Text of the last non-sidechain assistant record with text blocks after the last typed human turn; null if none or
 * unreadable. Over 16 KB, the end is kept (a reply ends with its question).
 * Reads only the file tail, cached by mtime + size like readLastHumanTurn.
 * shortcut: a final message line longer than 256 KB reads as null; read a bigger tail if that shows up.
 */
function keepEnd(t: string, cap = MESSAGE_CAP): string {
  const b = Buffer.from(t);
  if (b.length <= cap) return t;
  let i = b.length - cap;
  while (i < b.length && (b[i] & 0xc0) === 0x80) i++; // skip UTF-8 continuation bytes: start on a whole character
  return "…" + b.subarray(i).toString("utf8");
}

/**
 * Context tail: every assistant text since the last typed human turn (a Wake message is not typed), oldest first, with a
 * rule between messages. Over 64 KB, the end is kept.
 * shortcut: only the last 256 KB of the transcript is read, so an older message behind big tool output is dropped.
 */
export function readContextTail(path: string): string | null {
  const m = readLastAssistantMessage(path);
  return m && keepEnd(m.since.join("\n\n---\n\n"), TAIL_CAP);
}

/** The last assistant message: the full text (the Decisions block parser needs whole code fences) and the record uuid. */
export function readLastAssistantMessage(path: string): LastMessage | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const st = fstatSync(fd);
    const hit = lastTextCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;
    const len = Math.min(st.size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, st.size - len);
    const lines = buf.toString("utf8").split("\n");
    if (len < st.size) lines.shift(); // the tail starts mid-line
    let result: LastMessage | null = null;
    const since: string[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      let rec;
      try {
        rec = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (rec?.isSidechain === true) continue;
      if (rec?.type === "user" && rec.origin?.kind === "human") break; // an interrupted turn has no reply of its own
      if (rec?.type !== "assistant" || rec.isApiErrorMessage === true) continue;
      const c = rec.message?.content;
      const texts: string[] = typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text) : [];
      const t = texts.join("\n\n").trim();
      if (!t) continue;
      since.unshift(t);
      result ??= { text: t, uuid: typeof rec.uuid === "string" ? rec.uuid : "", since };
    }
    lastTextCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, result });
    return result;
  } catch {
    lastTextCache.delete(path);
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A Session is a Gate stop when it is idle, has a typed human turn, and its plan is newer than the last one. */
export function isGateStop(
  s: Pick<Session, "status" | "sessionId">,
  plan: GatePlanFile | null,
  human: LastHuman | null,
  records: DecisionRecord[],
): boolean {
  if (s.status !== "idle" || !plan || !human || human.lastHumanMs === null) return false;
  if (plan.mtimeMs <= human.lastHumanMs) return false;
  return !records.some(
    (r) => r.decision === "go" && r.sessionId === s.sessionId && r.planPath === plan.path && r.planSha256 === plan.sha256,
  );
}

const warned = new Set<string>(); // warn once per file name + mtime, not on every poll

function readJsonFiles(dir: string, prefix = ""): unknown[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json") && n.startsWith(prefix)); // never the *.key files
  } catch {
    return [];
  }
  const out: unknown[] = [];
  for (const n of names) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, n), "utf8")));
    } catch {
      let key = n;
      try {
        key += statSync(join(dir, n)).mtimeMs;
      } catch {
        // file vanished: warn once under the bare name
      }
      if (!warned.has(key)) {
        warned.add(key);
        console.warn(`session-reader: skipped bad file ${n}`);
      }
    }
  }
  return out;
}

function readPlan(path: string): GatePlanFile | null {
  try {
    const mtimeMs = statSync(path).mtimeMs; // stat first: a write between the two reads then looks newer, never older
    const bytes = readFileSync(path); // one read: the hash and the parse use the same bytes
    return { ...parseGatePlan(bytes), path, mtimeMs, markdown: bytes.toString("utf8") };
  } catch {
    return null;
  }
}

const workListDir = (home: string) => join(home, ".claude", "plans", "work-list");

/** Plan and Report cards of Work lists with no `Session:` line or no live Session ("No live Session"). */
export function listNoLiveSessionCards(views: SessionView[], home = homedir()) {
  return noLiveSessionCards(listWorkLists(workListDir(home)), new Set(views.map((v) => v.sessionId)));
}

export function listSessions(home = homedir()): SessionView[] {
  const views: SessionView[] = [];
  const workLists: WorkList[] = listWorkLists(workListDir(home));
  for (const raw of readJsonFiles(join(home, ".claude", "sessions"))) {
    const s = parseSession(raw);
    if (!s) continue; // unknown shape: hidden (readJsonFiles already warns about unparsable files)
    if (!isAlive(s.pid)) continue;
    const planPath = gatePlanPath(s.cwd, home);
    let gateStop = false;
    let plan: GatePlanFile | null = null;
    if (s.status === "idle" && existsSync(planPath)) {
      // Decision record files are named <sessionId>-<ms>.json (decision-sender.ts)
      const records = readJsonFiles(join(home, ".claude-center", "decisions"), `${s.sessionId}-`) as DecisionRecord[];
      plan = readPlan(planPath);
      gateStop = isGateStop(s, plan, readLastHumanTurn(transcriptPath(s.cwd, s.sessionId, home)), records);
    }
    const { name, ...rest } = s;
    const last = s.status === "idle" && !gateStop ? readLastAssistantMessage(transcriptPath(s.cwd, s.sessionId, home)) : null;
    // A Turn end needs at least one Open decision; any other idle Session goes under Working.
    // No uuid = no stable id (drafts would carry over to the next message), so no Turn end.
    const openDecisions = last?.uuid ? parseDecisionsBlock(last.text, `${s.sessionId}:${last.uuid}`) : [];
    const lastMessage = openDecisions.length ? keepEnd(last!.text) : null;
    // The card shows the same bytes (and sha256) that the stop check read; #8 sends that hash back.
    views.push({ ...rest, label: name ?? (basename(s.cwd) || s.cwd), planPath, gateStop, plan: gateStop ? plan : null, lastMessage, openDecisions, planCards: planCardsFor(workLists, s.sessionId), reportCards: reportCardsFor(workLists, s.sessionId) });
  }
  return views;
}

/** Context tail: the end of the last assistant message of a Session that has a Card (Gate, Block, or Plan); null for any other. Main reads it; the renderer sends only the id. */
export function contextTailFor(sessionId: unknown, views: SessionView[], home = homedir()): string | null {
  const v = typeof sessionId === "string" ? views.find((x) => x.sessionId === sessionId) : undefined;
  if (!v || !(v.gateStop || v.openDecisions.length || v.planCards.length || v.reportCards.length)) return null;
  return readContextTail(transcriptPath(v.cwd, v.sessionId, home));
}

export function watchSessions(onChange: (list: SessionView[]) => void, home = homedir()): () => void {
  let last = "";
  const emit = () => {
    const list = listSessions(home);
    const json = JSON.stringify(list);
    if (json !== last) {
      last = json;
      onChange(list);
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const debounced = () => {
    clearTimeout(timer);
    timer = setTimeout(emit, 200);
  };
  const watchers = [
    join(home, ".claude", "sessions"),
    join(home, ".claude", "plans"),
    workListDir(home),
    join(home, ".claude-center", "decisions"),
  ].flatMap((dir) => {
    try {
      const w = watch(dir, { recursive: dir === workListDir(home) }, debounced); // recursive works on macOS and Windows
      w.on("error", () => w.close()); // the poll covers a dead watcher
      return [w];
    } catch {
      return []; // a missing directory is not watched, even if it appears later; the poll covers it
    }
  });
  // Transcripts are never watched (too many, too noisy); the 5 s poll picks up a typed go.
  const poll = setInterval(emit, 5000);
  emit();
  return () => {
    clearTimeout(timer);
    clearInterval(poll);
    watchers.forEach((w) => w.close());
  };
}
