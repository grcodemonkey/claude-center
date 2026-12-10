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
  return bullets(lines.slice(last + 1)).map((item, n) => {
    const r = RECOMMENDED.exec(item);
    const head = r ? item.slice(0, r.index) : item;
    const recommended = r ? item.slice(r.index + r[0].length).trim() || null : null;
    const o = OPTIONS.exec(head);
    const question = (o ? head.slice(0, o.index) : head).trim();
    const options = o ? head.slice(o.index + o[0].length).split(" / ").map((s) => s.trim()).filter(Boolean) : [];
    return { id: `${idPrefix}:${n}`, question, options, recommended };
  });
}
