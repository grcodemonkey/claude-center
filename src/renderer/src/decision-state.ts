import type { DecisionRequest } from "../../preload/index.d";
import type { SessionView } from "../../main/session-types";

type Plan = NonNullable<SessionView["plan"]>;

/** Card state. An Override key that exists has an open field; a non-blank value is an Override. */
export type CardState = { overrides: Record<number, string>; mode: null | "ask" | "modify"; text: string };

export type CardAction =
  | { type: "override-open"; index: number }
  | { type: "override-set"; index: number; value: string }
  | { type: "override-drop"; index: number }
  | { type: "open"; mode: "ask" | "modify" }
  | { type: "text"; value: string }
  | { type: "close" };

export const initialState: CardState = { overrides: {}, mode: null, text: "" };

export function reducer(state: CardState, a: CardAction): CardState {
  switch (a.type) {
    case "override-open":
      return a.index in state.overrides ? state : { ...state, overrides: { ...state.overrides, [a.index]: "" } };
    case "override-set":
      return { ...state, overrides: { ...state.overrides, [a.index]: a.value } };
    case "override-drop": {
      const overrides = { ...state.overrides };
      delete overrides[a.index];
      return { ...state, overrides };
    }
    case "open":
      return { ...state, mode: a.mode };
    case "text":
      return { ...state, text: a.value };
    case "close":
      return { ...state, mode: null };
  }
}

/** A "Sent" snapshot stays while its Session is idle, at the same plan, and its status time has not changed (a missed busy turn changes it). */
type HasSha = { plan: Pick<Plan, "sha256"> | null };
type HasSince = HasSha & Pick<SessionView, "statusSince">;
export function snapshotStays(snapshot: HasSince, live: (HasSince & Pick<SessionView, "status">) | undefined): boolean {
  return live?.status === "idle" && live.statusSince === snapshot.statusSince && (!live.plan || live.plan.sha256 === snapshot.plan?.sha256);
}

export const isOverridden = (state: CardState, index: number): boolean => !!state.overrides[index]?.trim();

export function overrideCount(state: CardState): number {
  return Object.keys(state.overrides).filter((k) => isOverridden(state, Number(k))).length;
}

export function goLabel(n: number): string {
  if (n === 0) return "Go with recommendations";
  return n === 1 ? "Go with 1 override" : `Go with ${n} overrides`;
}

/** A question with no recommended answer needs an Override before Go. */
export function goBlocked(plan: Pick<Plan, "openQuestions">, state: CardState): boolean {
  return plan.openQuestions.some((q, i) => q.recommended === null && !isOverridden(state, i));
}

export function toRequest(
  session: Pick<SessionView, "sessionId"> & { plan: Pick<Plan, "sha256" | "openQuestions"> },
  state: CardState,
  decision: DecisionRequest["decision"],
): DecisionRequest {
  return {
    sessionId: session.sessionId,
    planSha256: session.plan.sha256,
    decision,
    overrides: session.plan.openQuestions.flatMap((q, i) =>
      isOverridden(state, i) ? [{ question: q.question, answer: state.overrides[i].trim() }] : [],
    ),
    text: decision === "go" ? null : state.text,
  };
}
