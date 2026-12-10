import type { SessionView } from "../main/session-types";

// Copies of the types in src/main/decision-sender.ts (that file imports Node, which the web tsconfig cannot read).
// No planPath or socketPath: main takes both from its own Session view.
/** A pasted image. Uint8Array crosses ipcRenderer.invoke by structured clone; main checks the bytes. */
export interface ImageInput {
  type: "image/png" | "image/jpeg";
  bytes: Uint8Array;
}

export interface DecisionRequest {
  sessionId: string;
  planSha256: string;
  decision: "go" | "ask" | "modify";
  overrides: { question: string; answer: string }[];
  text: string | null;
  images: ImageInput[];
}

export type SendResult =
  | { status: "sent" | "unreachable"; recordPath: string }
  | { status: "not-waiting" | "plan-changed" | "in-flight" };

export interface TurnAsk {
  sessionId: string;
  text: string;
  images: ImageInput[];
}

export type AskResult = { status: "sent" | "unreachable" } | { status: "not-waiting" | "in-flight" };

export interface Api {
  send(request: DecisionRequest): Promise<SendResult>;
  ask(request: TurnAsk): Promise<AskResult>;
  copyGoAndOpenWarp(): Promise<void>;
  listSessions(): Promise<SessionView[]>;
  onSessionsChanged(cb: (list: SessionView[]) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
