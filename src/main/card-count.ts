// Types only, no Node imports: main (Dock badge) and the renderer (deck header) both count with this.
import type { SessionView } from "./session-types";

/**
 * Cards not yet sent: per Session, one Gate card (a Gate stop with a plan; it has no Card otherwise) or one Turn end card,
 * plus its Plan and Report cards, less the Plan and Report card ids in `decided` (sent or held). "No live Session" Cards are not counted.
 */
export function unsentCardCount(views: SessionView[], decided: ReadonlySet<string>): number {
  return views.reduce((n, s) => {
    const first = s.gateStop && s.plan ? 1 : s.lastMessage !== null ? 1 : 0;
    return n + first + [...s.planCards, ...s.reportCards].filter((c) => !decided.has(c.id)).length;
  }, 0);
}
