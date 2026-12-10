// Types only, no Node imports: the web tsconfig reads these through the preload types.
export type Session = {
  pid: number;
  sessionId: string;
  cwd: string;
  name: string | null;
  kind: string;
  status: string;
  messagingSocketPath: string | null;
};
export type SessionView = Omit<Session, "name"> & {
  label: string;
  planPath: string;
  gateStop: boolean;
};
