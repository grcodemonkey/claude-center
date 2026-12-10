import type { PlanCard, ReportCard, SessionView } from "../main/session-types";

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

export interface BlockAnswers {
  sessionId: string;
  /** `block:<sessionId>:<message uuid>`. */
  cardId: string;
  /** Ids and answers only: main takes the questions from its own Session view. */
  answers: { decisionId: string; answer: string }[];
  images?: ImageInput[];
}

export type BlockResult = { status: "sent" | "unreachable" } | { status: "stale" | "not-waiting" | "in-flight" };

export interface PlanDecisionRequest {
  sessionId: string;
  /** One id, or several for a multi-select go (plain go only). */
  cardIds: string[];
  action: "go" | "manual" | "revise" | "skip";
  /** go only; absent = the card's own route and model. */
  model?: "sonnet" | "opus" | "fable";
  /** revise only. */
  text?: string | null;
  images?: ImageInput[];
  /** Overrides only; every other Open question takes its recommended answer. */
  overrides?: { cardId: string; question: string; answer: string }[];
}

export interface ReportDecisionRequest {
  sessionId: string;
  cardId: string;
  action: "post" | "fix";
  /** post: the edits (optional). fix: the note (required). */
  text?: string | null;
}

export type PlanSendResult =
  | { status: "sent" | "held"; recordPaths: string[] }
  /** replyText is the grammar line for Copy reply and open Warp. */
  | { status: "unreachable"; recordPaths: string[]; replyText: string }
  | { status: "stale" | "in-flight" };

export interface Api {
  sendPlanDecision(request: PlanDecisionRequest): Promise<PlanSendResult>;
  sendReportDecision(request: ReportDecisionRequest): Promise<PlanSendResult>;
  /** Card ids whose Wake message waits for the Session to finish its step. */
  heldCardIds(): Promise<string[]>;
  /** Plan and Report cards of Work lists with no live Session. */
  noLiveCards(): Promise<(PlanCard | ReportCard)[]>;
  /** The Plan file text of a Card, by Card id; null when the Card is unknown or changed. */
  planMarkdown(cardId: string): Promise<string | null>;
  /** Put the Card's reply line on the clipboard (main builds it); with openWarp, open Warp too. false = unknown Card, nothing copied. */
  copyReply(cardId: string, openWarp?: boolean): Promise<boolean>;
  send(request: DecisionRequest): Promise<SendResult>;
  /** Answer every line of a Block card in one Wake message (no Decision record). */
  answerBlock(request: BlockAnswers): Promise<BlockResult>;
  /** The end of the Session's last assistant message (Context tail); null when the Session has no Card or no message. */
  contextTail(sessionId: string): Promise<string | null>;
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
