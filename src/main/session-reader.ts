import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseGatePlan, type ParsedGatePlan } from "./gate-plan";
import type { DecisionRecord } from "./decision-sender";
import type { Session, SessionView } from "./session-types";

export type { Session, SessionView };

export type GatePlanFile = ParsedGatePlan & { path: string; mtimeMs: number; markdown: string };
// Gate rules this reader does not copy: permission_mode "plan" (the registry has no mode), a sidechain last
// record (the gate allows it; we only count non-sidechain turns), and the transcript slug for non-BMP or very
// long paths (the slug rule is inferred; a wrong path reads as "unreadable", which is not a stop).
// Copies of the regexes in ~/.claude/hooks/plan-gate.mjs. Keep them in step with the gate.
const APPROVAL = /\b(go|go ahead|approve[d]?|proceed|ship it|lgtm|do it)\b/i;
const SKIP = /\b(skip plan|no plan|just do it)\b/i;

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

/** Typed human turns, as the gate counts them. null = unreadable transcript (the gate allows then). */
type Approval = { humanTurns: number; lastApprovalMs: number | null };
const approvalCache = new Map<string, { mtimeMs: number; size: number; result: Approval }>();

// Cached per path; the file is reread only when its mtime or size changes.
export function readTranscriptApproval(path: string): Approval | null {
  let text: string;
  let st;
  try {
    st = statSync(path);
    const hit = approvalCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;
    text = readFileSync(path, "utf8");
  } catch {
    approvalCache.delete(path);
    return null;
  }
  let humanTurns = 0;
  let lastApprovalMs: number | null = null;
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
    humanTurns++;
    if (SKIP.test(t) || APPROVAL.test(t)) lastApprovalMs = Math.max(lastApprovalMs ?? 0, Date.parse(rec.timestamp) || 0);
  }
  const result = { humanTurns, lastApprovalMs };
  approvalCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

const TAIL_BYTES = 256 * 1024;
const MESSAGE_CAP = 16 * 1024;
const lastTextCache = new Map<string, { mtimeMs: number; size: number; result: string | null }>();

/**
 * Text of the last non-sidechain assistant record with text blocks after the last typed human turn; null if none or
 * unreadable. Over 16 KB, the end is kept (a reply ends with its question).
 * Reads only the file tail, cached by mtime + size like readTranscriptApproval.
 * shortcut: a final message line longer than 256 KB reads as null; read a bigger tail if that shows up.
 */
function keepEnd(t: string): string {
  const b = Buffer.from(t);
  if (b.length <= MESSAGE_CAP) return t;
  let i = b.length - MESSAGE_CAP;
  while (i < b.length && (b[i] & 0xc0) === 0x80) i++; // skip UTF-8 continuation bytes: start on a whole character
  return "…" + b.subarray(i).toString("utf8");
}

export function readLastAssistantText(path: string): string | null {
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
    let result: string | null = null;
    for (let i = lines.length - 1; i >= 0 && result === null; i--) {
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
      if (t) result = keepEnd(t);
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

/** A Session is a Gate stop when it is idle, has typed human turns, and its plan has no approval newer than the plan. */
export function isGateStop(
  s: Pick<Session, "status" | "sessionId">,
  plan: GatePlanFile | null,
  approval: { humanTurns: number; lastApprovalMs: number | null } | null,
  records: DecisionRecord[],
): boolean {
  if (s.status !== "idle" || !plan || !approval || approval.humanTurns === 0) return false;
  if (approval.lastApprovalMs !== null && approval.lastApprovalMs >= plan.mtimeMs) return false;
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

export function listSessions(home = homedir()): SessionView[] {
  const views: SessionView[] = [];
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
      gateStop = isGateStop(s, plan, readTranscriptApproval(transcriptPath(s.cwd, s.sessionId, home)), records);
    }
    const { name, ...rest } = s;
    const lastMessage = s.status === "idle" && !gateStop ? readLastAssistantText(transcriptPath(s.cwd, s.sessionId, home)) : null;
    // The card shows the same bytes (and sha256) that the stop check read; #8 sends that hash back.
    views.push({ ...rest, label: name ?? (basename(s.cwd) || s.cwd), planPath, gateStop, plan: gateStop ? plan : null, lastMessage });
  }
  return views;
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
    join(home, ".claude-center", "decisions"),
  ].flatMap((dir) => {
    try {
      const w = watch(dir, debounced);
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
