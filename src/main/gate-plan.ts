import { createHash } from "node:crypto";

import type { ParsedGatePlan, RiskLevel } from "./session-types";

export type { ParsedGatePlan, RiskLevel };

// ` — Recommended: ` (Gate plan) or ` → Recommended: ` (/work-list plan, with an optional `Q: ` prefix)
const SEPARATOR = / [—→] Recommended:(?: |$)/;

// Lines outside code fences, so a plan that quotes the format example is not misread.
export function unfencedLines(text: string): string[] {
  let inFence = false;
  return text.split(/\r?\n/).filter((line) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return false;
    }
    return !inFence;
  });
}

// The lines of the `##` section with this name, up to the next level 1 or 2 heading; null if absent.
export function section(lines: string[], name: string): string[] | null {
  const start = lines.findIndex((l) => {
    const m = /^##\s+(.*)$/.exec(l);
    return m !== null && m[1].trim().toLowerCase() === name;
  });
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  return end < 0 ? rest : rest.slice(0, end);
}

// `- ` or `* ` lines; an indented line right after one continues it.
export function bullets(lines: string[] | null): string[] {
  const items: string[] = [];
  let open = false;
  for (const line of lines ?? []) {
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      items.push(bullet[1].trim());
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      items[items.length - 1] += " " + line.trim();
    } else {
      open = false;
    }
  }
  return items;
}

export function parseOpenQuestions(lines: string[] | null): { question: string; recommended: string | null }[] {
  return bullets(lines).map((raw) => {
    const item = raw.replace(/^Q:\s+/, "");
    const m = SEPARATOR.exec(item);
    return m
      ? { question: item.slice(0, m.index), recommended: item.slice(m.index + m[0].length).trim() || null }
      : { question: item, recommended: null };
  });
}

export function parseGatePlan(bytes: Buffer): ParsedGatePlan {
  // Hash the raw bytes, as ~/.claude/hooks/plan-gate.mjs does.
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const lines = unfencedLines(bytes.toString("utf8"));

  const title = lines.find((l) => l.startsWith("# "))?.slice(2) ?? null;

  const context = section(lines, "context")?.map((l) => l.trim());
  const first = context?.findIndex((l) => l !== "") ?? -1;
  const rest = first < 0 ? [] : context!.slice(first);
  const end = rest.indexOf("");
  const summary = rest.slice(0, end < 0 ? undefined : end).join(" ") || null;

  const riskSection = section(lines, "risks");
  const risks = bullets(riskSection).map((item) => {
    const tag = /^\[(high|medium|low)\]\s*(.*)$/i.exec(item);
    return tag
      ? { level: tag[1].toLowerCase() as RiskLevel, text: tag[2] }
      : { level: "medium" as const, text: item };
  });

  const questionSection = section(lines, "open questions");
  const openQuestions = parseOpenQuestions(questionSection);

  const recommendationSection = section(lines, "recommendations");
  const recommendations = bullets(recommendationSection);

  const hasFixedSections = [riskSection, questionSection, recommendationSection].some((s) => s !== null);

  return { title, summary, risks, openQuestions, recommendations, hasFixedSections, sha256 };
}
