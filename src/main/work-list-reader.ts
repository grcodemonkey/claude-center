import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOpenQuestions, section, unfencedLines } from "./gate-plan";
import type { PlanCard, ReportCard } from "./session-types";

export type { PlanCard, ReportCard };

export type WorkListState = { sessionId: string | null; rows: Record<string, string>[] };
/** A Work list with its Plan and Report cards. sessionId is null when state.md has no `Session:` line. */
export type WorkList = { list: string; sessionId: string | null; planCards: PlanCard[]; reportCards: ReportCard[] };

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

const unmark = (l: string) => l.replace(/[*_`]/g, "").trim(); // `**Merge state:** merged` reads as `Merge state: merged`
const urlIn = (l: string | undefined) => /https?:\/\/[^\s)>\]]+/.exec(l ?? "")?.[0] ?? null;

/**
 * Parse a Report file leniently: the format is free markdown, so every field except the id is best-effort (null or []).
 * shortcut: evidence paths cannot hold spaces, and only the first line of a time entry is read; upgrade if the skill's reports need more.
 */
export function parseReportCard(bytes: Buffer, list: string, reportPath: string, taskId: string, taskName: string): ReportCard {
  const markdown = bytes.toString("utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const lines = unfencedLines(markdown);
  const title = lines.find((l) => l.startsWith("# "))?.slice(2).trim() || taskName;
  const urls = lines.filter((l) => urlIn(l));
  const taskUrl = urlIn(urls.find((l) => /task/i.test(l)));
  const prUrl = urlIn(urls.find((l) => /\/pull\/\d+/.test(l))) ?? urlIn(urls.find((l) => /\b(PR|pull request)\b/i.test(l)));
  const mergeState = lines.map((l) => /^[-*\s]*merge(?:\s+state)?\s*[:—–-]\s*(.+)$/i.exec(unmark(l))?.[1]).find(Boolean) ?? null;
  const evidence = [...new Set(lines.flatMap((l) => l.match(/[^\s`()"'<>[\]|]+\.(?:png|jpe?g)\b/gi) ?? []).filter((p) => !/^https?:/i.test(p)))];
  const at = lines.findIndex((l) => /^[-*\s#]*time entry\b/i.test(unmark(l)));
  const timeEntry = at < 0 ? null : unmark(lines[at]).replace(/^[-*\s#]*time entry\s*[:—–-]?\s*/i, "") || unmark(lines.slice(at + 1).find((l) => l.trim()) ?? "").replace(/^[-*\s]+/, "") || null;
  return { id: `report:${list}:${taskId}:${sha256}`, list, taskId, title, reportPath, sha256, markdown, taskUrl, prUrl, mergeState, evidence, timeEntry };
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

// A task ID names the record file (card-sender SAFE_ID): a row with another ID makes no Card, not a Card that always fails.
const safeId = (id: string | undefined): id is string => !!id && /^[\w#-][\w.#-]*$/.test(id) && !id.includes("..");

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
    if (row.phase !== "planned" || !safeId(row.id)) continue; // exact match: `build(ready11-15)` and `plan-only` make no Card
    const name = newestPlanFile(files, row.id);
    if (!name) continue;
    try {
      const card = parsePlanCard(readFileSync(join(dir, name)), list, join(dir, name));
      if (card && card.taskId === row.id) planCards.push(card); // the title ID must be the row ID: it names the record file
    } catch {
      // plan vanished between readdir and read: no Card this time
    }
  }
  const reportCards: ReportCard[] = [];
  for (const row of state.rows) {
    const name = `${row.id}-report.md`;
    if (row.phase !== "reported" || !safeId(row.id) || !files.includes(name)) continue; // the name must be a real entry of this folder
    try {
      reportCards.push(parseReportCard(readFileSync(join(dir, name)), list, join(dir, name), row.id, row.task || row.id));
    } catch {
      // report vanished between readdir and read: no Card this time
    }
  }
  return { list, sessionId: state.sessionId, planCards, reportCards };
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

/** Report cards of the Work lists that link to this Session. */
export const reportCardsFor = (lists: WorkList[], sessionId: string): ReportCard[] =>
  lists.filter((l) => l.sessionId === sessionId).flatMap((l) => l.reportCards);

/** Plan and Report cards for "No live Session": no `Session:` line, or a Session that is not in `liveIds`. */
export const noLiveSessionCards = (lists: WorkList[], liveIds: Set<string>): (PlanCard | ReportCard)[] =>
  lists.filter((l) => !l.sessionId || !liveIds.has(l.sessionId)).flatMap((l) => [...l.planCards, ...l.reportCards]);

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
