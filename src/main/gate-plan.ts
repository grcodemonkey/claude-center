import { createHash } from "node:crypto";

export type RiskLevel = "high" | "medium" | "low";

export type ParsedGatePlan = {
  title: string | null;
  summary: string | null;
  risks: { level: RiskLevel; text: string }[];
  openQuestions: { question: string; recommended: string | null }[];
  recommendations: string[];
  hasFixedSections: boolean;
  sha256: string;
};

const SEPARATOR = " — Recommended: ";

// Lines outside code fences, so a plan that quotes the format example is not misread.
function unfencedLines(text: string): string[] {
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
function section(lines: string[], name: string): string[] | null {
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
function bullets(lines: string[] | null): string[] {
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

export function parseGatePlan(bytes: Buffer): ParsedGatePlan {
  // Hash the raw bytes, as ~/.claude/hooks/plan-gate.mjs does.
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const lines = unfencedLines(bytes.toString("utf8"));

  const title = lines.find((l) => l.startsWith("# "))?.slice(2) ?? null;

  const context = section(lines, "context");
  const para = (context ?? []).filter((_, i, all) => {
    const first = all.findIndex((l) => l.trim() !== "");
    const blank = all.findIndex((l, j) => j > first && l.trim() === "");
    return first >= 0 && i >= first && (blank < 0 || i < blank);
  });
  const summary = context ? para.map((l) => l.trim()).join(" ") || null : null;

  const risks = bullets(section(lines, "risks")).map((item) => {
    const tag = /^\[(high|medium|low)\]\s*(.*)$/i.exec(item);
    return tag
      ? { level: tag[1].toLowerCase() as RiskLevel, text: tag[2] }
      : { level: "medium" as const, text: item };
  });

  const openQuestions = bullets(section(lines, "open questions")).map((item) => {
    const i = item.indexOf(SEPARATOR);
    return i < 0
      ? { question: item, recommended: null }
      : { question: item.slice(0, i), recommended: item.slice(i + SEPARATOR.length) };
  });

  const recommendations = bullets(section(lines, "recommendations"));

  const hasFixedSections = ["risks", "open questions", "recommendations"].some(
    (n) => section(lines, n) !== null,
  );

  return { title, summary, risks, openQuestions, recommendations, hasFixedSections, sha256 };
}
