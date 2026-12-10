import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOpenQuestions, section, unfencedLines } from "./gate-plan";
import type { PlanCard } from "./session-types";

export type { PlanCard };

export type WorkListState = { sessionId: string | null; rows: Record<string, string>[] };
/** A Work list with its Plan cards. sessionId is null when state.md has no `Session:` line. */
export type WorkList = { list: string; sessionId: string | null; planCards: PlanCard[] };

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** Parse state.md: the `Session: <id>` header line and the first table, keyed by lower-case header text. */
export function parseWorkListState(text: string): WorkListState {
  const lines = text.split(/\r?\n/);
  const sessionId = lines.map((l) => /^Session:\s*(\S+)/.exec(l)?.[1]).find(Boolean) ?? null;
  const start = lines.findIndex((l) => l.trim().startsWith("|"));
  const rows: Record<string, string>[] = [];
  if (start < 0) return { sessionId, rows };
  const head = cells(lines[start]).map((h) => h.toLowerCase());
  for (const line of lines.slice(start + 1)) {
    if (!line.trim().startsWith("|")) break; // the first table ends at the first non-table line
    const c = cells(line);
    if (c.every((x) => /^:?-+:?$/.test(x))) continue; // separator row
    rows.push(Object.fromEntries(head.map((h, i) => [h, c[i] ?? ""])));
  }
  return { sessionId, rows };
}

const SECTIONS = ["approach", "changes", "evidence", "route", "build model", "size", "risks"] as const;

/** Parse a Plan file; list and sha256 come from the caller. Null when the title is not `# <ID> — <task name>`. */
export function parsePlanCard(bytes: Buffer, list: string, planPath: string): PlanCard | null {
  const lines = unfencedLines(bytes.toString("utf8"));
  const title = /^#\s+(\S+)\s+[—-]\s+(.+)$/.exec(lines.find((l) => l.startsWith("# ")) ?? "");
  if (!title) return null;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const text = (name: string) => section(lines, name)?.join("\n").trim() || null;
  const titleAt = lines.findIndex((l) => l.startsWith("# "));
  const url = /https?:\/\/[^\s)>]+/.exec(lines.slice(titleAt + 1).find((l) => l.trim() !== "") ?? ""); // the first line after the title
  const [approach, changes, evidence, route, buildModel, size, risks] = SECTIONS.map(text);
  return {
    id: `plan:${list}:${title[1]}:${sha256}`,
    list,
    taskId: title[1],
    taskName: title[2].trim(),
    taskUrl: url?.[0] ?? null,
    planPath,
    sha256,
    approach,
    changes,
    evidence,
    route,
    buildModel,
    size,
    risks,
    openQuestions: parseOpenQuestions(section(lines, "open questions")),
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The newest `<ID>-revN-plan.md` (N numeric), else `<ID>-plan.md`; null if neither exists.
function newestPlanFile(files: string[], id: string): string | null {
  const re = new RegExp(`^${escapeRe(id)}(?:-rev(\\d+))?-plan\\.md$`);
  let best: { name: string; rev: number } | null = null;
  for (const name of files) {
    const m = re.exec(name);
    const rev = m ? Number(m[1] ?? 0) : -1;
    if (m && (!best || rev > best.rev)) best = { name, rev };
  }
  return best?.name ?? null;
}

export function readWorkList(dir: string, list: string): WorkList | null {
  let state: WorkListState;
  let files: string[];
  try {
    state = parseWorkListState(readFileSync(join(dir, "state.md"), "utf8"));
    files = readdirSync(dir);
  } catch {
    return null; // no state.md: not a Work list
  }
  const planCards: PlanCard[] = [];
  for (const row of state.rows) {
    if (row.phase !== "planned" || !row.id) continue; // exact match: `build(ready11-15)` and `plan-only` make no Card
    const name = newestPlanFile(files, row.id);
    if (!name) continue;
    try {
      const card = parsePlanCard(readFileSync(join(dir, name)), list, join(dir, name));
      if (card && card.taskId === row.id) planCards.push(card); // the title ID must be the row ID: it names the record file
    } catch {
      // plan vanished between readdir and read: no Card this time
    }
  }
  return { list, sessionId: state.sessionId, planCards };
}

/** Every Work list under `<home>/.claude/plans/work-list/` (or any directory of list folders). */
export function listWorkLists(workListDir: string): WorkList[] {
  let names: string[];
  try {
    names = readdirSync(workListDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  return names.flatMap((n) => readWorkList(join(workListDir, n), n) ?? []);
}

/** Plan cards of the Work lists that link to this Session (two lists can link to one Session). */
export const planCardsFor = (lists: WorkList[], sessionId: string): PlanCard[] =>
  lists.filter((l) => l.sessionId === sessionId).flatMap((l) => l.planCards);

/** Plan cards for "No live Session": no `Session:` line, or a Session that is not in `liveIds`. */
export const noLiveSessionCards = (lists: WorkList[], liveIds: Set<string>): PlanCard[] =>
  lists.filter((l) => !l.sessionId || !liveIds.has(l.sessionId)).flatMap((l) => l.planCards);

/** The Plan file text of one Card, found by Card id in main's own list. Null when the id is unknown or the file changed since (stale). */
export function planMarkdownFor(cards: PlanCard[], cardId: string): string | null {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return null;
  try {
    const bytes = readFileSync(card.planPath);
    return createHash("sha256").update(bytes).digest("hex") === card.sha256 ? bytes.toString("utf8") : null;
  } catch {
    return null;
  }
}
