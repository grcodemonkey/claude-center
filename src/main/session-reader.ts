import { existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseGatePlan, type ParsedGatePlan } from "./gate-plan";
import type { Session, SessionView } from "./session-types";

export type { Session, SessionView };

export type GatePlanFile = ParsedGatePlan & { path: string; mtimeMs: number };
export type DecisionRecord = { decision?: string; sessionId?: string; planPath?: string; planSha256?: string };
// Copies of the regexes in ~/.claude/hooks/plan-gate.mjs. Keep them in step with the gate.
const APPROVAL = /\b(go|go ahead|approve[d]?|proceed|ship it|lgtm|do it)\b/i;
const SKIP = /\b(skip plan|no plan|just do it)\b/i;

/** Parse one registry file. An unknown shape returns null (hidden and logged by the caller). */
export function parseSession(raw: unknown): Session | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.pid !== "number" || typeof r.sessionId !== "string" || typeof r.cwd !== "string") return null;
  if (typeof r.status !== "string") return null;
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    name: typeof r.name === "string" && r.name ? r.name : null,
    kind: typeof r.kind === "string" ? r.kind : "",
    status: r.status,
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
export function readTranscriptApproval(path: string): { humanTurns: number; lastApprovalMs: number | null } | null {
  let text: string;
  try {
    // shortcut: reads the whole transcript; upgrade to a tail read if large files slow the 5 s poll
    text = readFileSync(path, "utf8");
  } catch {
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
  return { humanTurns, lastApprovalMs };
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

function readJsonFiles(dir: string): unknown[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json")); // never the *.key files
  } catch {
    return [];
  }
  const out: unknown[] = [];
  for (const n of names) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, n), "utf8")));
    } catch {
      console.warn(`session-reader: skipped bad file ${n}`);
    }
  }
  return out;
}

function readPlan(path: string): GatePlanFile | null {
  try {
    const bytes = readFileSync(path); // one read: the hash and the parse use the same bytes
    return { ...parseGatePlan(bytes), path, mtimeMs: statSync(path).mtimeMs };
  } catch {
    return null;
  }
}

export function listSessions(home = homedir()): SessionView[] {
  const records = readJsonFiles(join(home, ".claude-center", "decisions")) as DecisionRecord[];
  const views: SessionView[] = [];
  for (const raw of readJsonFiles(join(home, ".claude", "sessions"))) {
    const s = parseSession(raw);
    if (!s) {
      console.warn("session-reader: hid a registry entry with an unknown shape");
      continue;
    }
    if (!isAlive(s.pid)) continue;
    const planPath = gatePlanPath(s.cwd, home);
    let gateStop = false;
    if (s.status === "idle" && existsSync(planPath)) {
      gateStop = isGateStop(s, readPlan(planPath), readTranscriptApproval(transcriptPath(s.cwd, s.sessionId, home)), records);
    }
    const { name, ...rest } = s;
    views.push({ ...rest, label: name ?? (basename(s.cwd) || s.cwd), planPath, gateStop });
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
      return [watch(dir, debounced)];
    } catch {
      return []; // a missing directory is skipped; the poll still runs
    }
  });
  const poll = setInterval(emit, 5000);
  emit();
  return () => {
    clearTimeout(timer);
    clearInterval(poll);
    watchers.forEach((w) => w.close());
  };
}
