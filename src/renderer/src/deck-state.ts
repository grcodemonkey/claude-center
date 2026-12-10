import type { PlanCard, SessionView } from "../../main/session-types";

/** One Card on the deck. `key` is the selection key: the Card id for a Plan card, `gate:<sessionId>` or `turn:<sessionId>` otherwise. */
export type DeckCard = { key: string; kind: "gate" | "turn" | "plan"; title: string; plan?: PlanCard };
export type DeckGroup = { session: SessionView; cards: DeckCard[] };
export type Deck = { groups: DeckGroup[]; noLive: DeckCard[]; working: SessionView[] };

const planDeckCard = (c: PlanCard): DeckCard => ({ key: c.id, kind: "plan", title: `${c.taskId} — ${c.taskName}`, plan: c });

// A Session that is not at rest has no "waiting" time, so it goes last.
const since = (s: SessionView) => (s.status === "idle" || s.status === "shell" ? s.statusSince : null) ?? Number.MAX_SAFE_INTEGER;

/** Cards grouped by Session, oldest group first; each group lists its Gate or Turn end card, then its Plan cards. Sessions with no Card are Working. */
export function buildDeck(views: SessionView[], noLive: PlanCard[]): Deck {
  const groups: DeckGroup[] = [];
  const working: SessionView[] = [];
  for (const s of views) {
    const cards: DeckCard[] = [];
    if (s.gateStop && s.plan) cards.push({ key: `gate:${s.sessionId}`, kind: "gate", title: "Plan gate" });
    else if (s.lastMessage !== null) cards.push({ key: `turn:${s.sessionId}`, kind: "turn", title: "Your turn" });
    cards.push(...s.planCards.map(planDeckCard));
    if (cards.length) groups.push({ session: s, cards });
    else working.push(s);
  }
  groups.sort((a, b) => since(a.session) - since(b.session));
  return { groups, noLive: noLive.map(planDeckCard), working };
}

/** Every Card in deck order (the order of the ↑/↓ keys). */
export const deckCards = (d: Deck): { card: DeckCard; session: SessionView | null }[] => [
  ...d.groups.flatMap((g) => g.cards.map((card) => ({ card, session: g.session }))),
  ...d.noLive.map((card) => ({ card, session: null })),
];

/** Cards of live Sessions (the "Waiting for you" count). */
export const liveCardCount = (d: Deck): number => d.groups.reduce((n, g) => n + g.cards.length, 0);

/** The grammar line for a go with the Card's own route and model. */
export const goReplyLine = (taskId: string): string => `go ${taskId}`;
