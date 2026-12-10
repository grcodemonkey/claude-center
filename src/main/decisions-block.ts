import { bullets, unfencedLines } from "./gate-plan";
import type { OpenDecision } from "./session-types";

const RECOMMENDED = / — Recommended:(?: |$)/;
const OPTIONS = / — Options:(?: |$)/;

/**
 * The Open decisions of the `## Open decisions` block of one assistant message (spec: `decisions-block`).
 * The block counts only when it is the last level 1 or 2 heading of the message; no block gives [].
 */
export function parseDecisionsBlock(text: string, idPrefix: string): OpenDecision[] {
  const lines = unfencedLines(text);
  let last = -1;
  for (let i = lines.length - 1; i >= 0 && last < 0; i--) if (/^#{1,2}\s/.test(lines[i])) last = i;
  if (last < 0 || lines[last].replace(/^#{1,2}\s+/, "").trim().toLowerCase() !== "open decisions") return [];
  return bullets(lines.slice(last + 1))
    .map((item) => {
      // Either order of the two parts: each value runs to the other separator, or to the line end.
      const r = RECOMMENDED.exec(item);
      const o = OPTIONS.exec(item);
      const value = (m: RegExpExecArray | null, other: RegExpExecArray | null) =>
        m ? item.slice(m.index + m[0].length, other && other.index > m.index ? other.index : undefined).trim() : null;
      const question = item.slice(0, Math.min(r?.index ?? item.length, o?.index ?? item.length)).trim();
      const options = value(o, r)?.split(" / ").map((s) => s.trim()).filter(Boolean) ?? [];
      return { question, options, recommended: value(r, o) || null };
    })
    .filter((d) => d.question) // an empty `- ` line is not a decision
    .map((d, n) => ({ id: `${idPrefix}:${n}`, ...d }));
}
