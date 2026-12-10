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
/** One choice that waits for Jeremy (CONTEXT.md). `options` is empty for a free-text answer. */
export type OpenDecision = {
  /** Stable while its source does not change: `<sessionId>:<message uuid>:<n>` for a Decisions block line. */
  id: string;
  question: string;
  options: string[];
  recommended: string | null;
};

/** A Plan card (CONTEXT.md): one `planned` row of a Work list, with its parsed Plan file. */
export type PlanCard = {
  /** `plan:<list>:<ID>:<plan sha256>`; a rewritten plan is a new Card. */
  id: string;
  list: string;
  taskId: string;
  taskName: string;
  taskUrl: string | null;
  planPath: string;
  sha256: string;
  /** Plan template sections as trimmed text, keyed by lower-case heading; absent = null. */
  approach: string | null;
  changes: string | null;
  evidence: string | null;
  route: string | null;
  buildModel: string | null;
  size: string | null;
  risks: string | null;
  openQuestions: { question: string; recommended: string | null }[];
};

/** A Report card (CONTEXT.md): one `reported` row of a Work list, with its `<ID>-report.md`. Fields after `markdown` are best-effort. */
export type ReportCard = {
  /** `report:<list>:<ID>:<report sha256>`; a rewritten report is a new Card. */
  id: string;
  list: string;
  taskId: string;
  /** The report's first `# ` line, else the row's task name. */
  title: string;
  reportPath: string;
  sha256: string;
  markdown: string;
  taskUrl: string | null;
  prUrl: string | null;
  mergeState: string | null;
  /** Paths to .png/.jpg files named in the report. */
  evidence: string[];
  timeEntry: string | null;
};

export const isReportCard = (c: PlanCard | ReportCard): c is ReportCard => "reportPath" in c;

export type SessionView = Omit<Session, "name"> & {
  label: string;
  planPath: string;
  gateStop: boolean;
  /** The parsed Gate plan and its raw text, from one read; set only for a Gate stop. */
  plan: (ParsedGatePlan & { markdown: string; mtimeMs: number }) | null;
  /** Text of the last non-sidechain assistant message; set only for a Turn end (openDecisions is not empty). */
  lastMessage: string | null;
  /** The Open decisions of a Turn end's Decisions block; [] for any other Session. */
  openDecisions: OpenDecision[];
  /** Plan cards of the Work lists linked to this Session. */
  planCards: PlanCard[];
  /** Report cards of the Work lists linked to this Session. */
  reportCards: ReportCard[];
};
