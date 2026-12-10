export interface DecisionInput {
  sessionId: string;
  planPath: string;
  planSha256: string;
  decision: "go" | "ask" | "modify";
  overrides: { question: string; answer: string }[];
  text: string | null;
  socketPath: string;
}

export interface SendResult {
  status: "sent" | "unreachable";
  recordPath: string;
}

export interface Api {
  send(decision: DecisionInput): Promise<SendResult>;
  copyGoAndOpenWarp(): Promise<void>;
}

declare global {
  interface Window {
    api: Api;
  }
}
