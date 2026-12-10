import type { DecisionRequest, ImageInput } from "../../preload/index.d";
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

/** The images go in later (App reads the bytes after the card shows "Sending…"). */
export function toRequest(
  session: Pick<SessionView, "sessionId"> & { plan: Pick<Plan, "sha256" | "openQuestions"> },
  state: CardState,
  decision: DecisionRequest["decision"],
): Omit<DecisionRequest, "images"> {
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

// Same limits as validateImages in src/main/decision-sender.ts; main checks again.
const IMAGE_TYPES = ["image/png", "image/jpeg"];
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The files of a paste. None when the paste has text: the normal text paste wins, and the files are ignored. */
export const pastedFiles = (data: Pick<DataTransfer, "files" | "types"> | null): File[] =>
  !data || Array.from(data.types ?? []).includes("text/plain") ? [] : Array.from(data.files ?? []);

/** Add pasted files to the box. Other types, files over 5 MB, and a 6th image are refused with a reason. */
export function addImages(current: File[], files: File[]): { images: File[]; refused: string | null } {
  const images = [...current];
  let refused: string | null = null;
  for (const f of files) {
    if (!IMAGE_TYPES.includes(f.type)) refused = "Only PNG and JPEG images can be pasted.";
    else if (f.size > MAX_IMAGE_BYTES) refused = "An image must be 5 MB or less.";
    else if (images.length >= MAX_IMAGES) refused = `You can send at most ${MAX_IMAGES} images.`;
    else images.push(f);
  }
  return { images, refused };
}

export const readImages = (files: File[]): Promise<ImageInput[]> =>
  Promise.all(files.map(async (f) => ({ type: f.type as ImageInput["type"], bytes: new Uint8Array(await f.arrayBuffer()) })));
