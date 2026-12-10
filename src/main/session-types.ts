// Types only, no Node imports: the web tsconfig reads these through the preload types.
export type RiskLevel = "high" | "medium" | "low";

export type ParsedGatePlan = {
  title: string | null;
  summary: string | null;
  risks: { level: RiskLevel; text: string }[];
  openQuestions: { question: string; recommended: string | null }[];
  recommendations: string[];
  hasFixedSections: boolean;
  sha256: string;
};

export type Session = {
  pid: number;
  sessionId: string;
  cwd: string;
  name: string | null;
  kind: string;
  status: string;
  /** Epoch ms of the last status change (registry `statusUpdatedAt`); null when absent. */
  statusSince: number | null;
  messagingSocketPath: string | null;
};
export type SessionView = Omit<Session, "name"> & {
  label: string;
  planPath: string;
  gateStop: boolean;
  /** The parsed Gate plan and its raw text, from one read; set only for a Gate stop. */
  plan: (ParsedGatePlan & { markdown: string; mtimeMs: number }) | null;
  /** Text of the last non-sidechain assistant message; set only for an idle Session that is not a Gate stop (a Turn end). */
  lastMessage: string | null;
};
