import type { OpenDecision, PlanCard } from "../../main/session-types";
import { goBlocked, isOverridden, type CardState } from "./decision-state";
import type { Deck } from "./deck-state";

/** Answers of a Block card by decision id. */
export type Answers = Record<string, string>;

export const blockComplete = (ds: OpenDecision[], a: Answers): boolean => ds.every((d) => !!a[d.id]?.trim());
/** Answers in block order, as main wants them: ids and answers only. */
export const blockPairs = (ds: OpenDecision[], a: Answers) => ds.map((d) => ({ decisionId: d.id, answer: a[d.id].trim() }));
/** The nth option (1-based, the ⌘1…⌘9 keys); null when the line has no such option. */
export const optionAt = (d: OpenDecision, n: number): string | null => d.options[n - 1] ?? null;
/** The line the keys act on: the one Jeremy picked, else the first without an answer; -1 when every line has one (the keys do nothing). */
export const currentLine = (ds: OpenDecision[], a: Answers, picked: number | null): number =>
  picked !== null && picked < ds.length ? picked : ds.findIndex((d) => !a[d.id]?.trim());
/** A send happens once: when an answer completes the set for the first time. Changing an answer later, or a retry, is a separate act. */
export const completesSet = (ds: OpenDecision[], prev: Answers, next: Answers): boolean => !blockComplete(ds, prev) && blockComplete(ds, next);

/** Plan cards of a selection, grouped by Session in deck order (one go per Session). "No live Session" Cards cannot be selected. */
export function groupSelection(deck: Pick<Deck, "groups">, picked: readonly string[]): { sessionId: string; cards: PlanCard[] }[] {
  return deck.groups.flatMap((g) => {
    const cards = g.cards.flatMap((c) => (c.plan && picked.includes(c.key) ? [c.plan] : []));
    return cards.length ? [{ sessionId: g.session.sessionId, cards }] : [];
  });
}

/** Selected Card ids that are not in a live group (a Session left, or the Card is "No live Session"). A go must not leave them out unseen. */
export const droppedSelection = (deck: Pick<Deck, "groups">, picked: readonly string[]): string[] => {
  const live = new Set(deck.groups.flatMap((g) => g.cards.flatMap((c) => (c.plan ? [c.key] : []))));
  return picked.filter((id) => !live.has(id));
};

/** Overrides of a multi-select go, as the request wants them, or the first Card whose question has no answer (the go is blocked). Same rule as a single go. */
export function selectionOverrides(cards: PlanCard[], drafts: Record<string, CardState | undefined>): { cardId: string; question: string; answer: string }[] | { blocked: PlanCard } {
  const out: { cardId: string; question: string; answer: string }[] = [];
  for (const c of cards) {
    const state = drafts[c.id] ?? { overrides: {}, mode: null, text: "" };
    if (goBlocked(c, state)) return { blocked: c };
    c.openQuestions.forEach((q, i) => isOverridden(state, i) && out.push({ cardId: c.id, question: q.question, answer: state.overrides[i].trim() }));
  }
  return out;
}
