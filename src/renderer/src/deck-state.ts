import { isReportCard, type PlanCard, type ReportCard, type SessionView } from "../../main/session-types";
import { blockCardId } from "../../main/block-card";

/** One Card on the deck. `key` is the selection key: the Card id for a Plan or Report card, `gate:<sessionId>` or `block:<sessionId>:<message uuid>` otherwise. */
export type DeckCard = { key: string; kind: "gate" | "block" | "plan" | "report"; title: string; plan?: PlanCard; report?: ReportCard };
export type DeckGroup = { session: SessionView; cards: DeckCard[] };
export type Deck = { groups: DeckGroup[]; noLive: DeckCard[]; working: SessionView[] };

const planDeckCard = (c: PlanCard): DeckCard => ({ key: c.id, kind: "plan", title: `${c.taskId} — ${c.taskName}`, plan: c });

const reportDeckCard = (c: ReportCard): DeckCard => ({ key: c.id, kind: "report", title: c.title.startsWith(c.taskId) ? c.title : `${c.taskId} — ${c.title}`, report: c });
const anyDeckCard = (c: PlanCard | ReportCard): DeckCard => (isReportCard(c) ? reportDeckCard(c) : planDeckCard(c));

// A Session that is not at rest has no "waiting" time, so it goes last.
const since = (s: SessionView) => (s.status === "idle" || s.status === "shell" ? s.statusSince : null) ?? Number.MAX_SAFE_INTEGER;

/** Cards grouped by Session, oldest group first; each group lists its Gate or Turn end card, then its Plan and Report cards. Sessions with no Card are Working. */
export function buildDeck(views: SessionView[], noLive: (PlanCard | ReportCard)[]): Deck {
  const groups: DeckGroup[] = [];
  const working: SessionView[] = [];
  for (const s of views) {
    const cards: DeckCard[] = [];
    if (s.gateStop && s.plan) cards.push({ key: `gate:${s.sessionId}`, kind: "gate", title: "Plan gate" });
    else if (s.lastMessage !== null) cards.push({ key: blockCardId(s.openDecisions) ?? `block:${s.sessionId}`, kind: "block", title: "Your turn" });
    cards.push(...s.planCards.map(planDeckCard), ...s.reportCards.map(reportDeckCard));
    if (cards.length) groups.push({ session: s, cards });
    else working.push(s);
  }
  groups.sort((a, b) => since(a.session) - since(b.session));
  return { groups, noLive: noLive.map(anyDeckCard), working };
}

/** Every Card in deck order (the order of the ↑/↓ keys). */
export const deckCards = (d: Deck): { card: DeckCard; session: SessionView | null }[] => [
  ...d.groups.flatMap((g) => g.cards.map((card) => ({ card, session: g.session }))),
  ...d.noLive.map((card) => ({ card, session: null })),
];
