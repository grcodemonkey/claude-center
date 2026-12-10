import type { SessionView } from "../../main/session-types";
import { minutes } from "./minutes";

const withMin = (text: string, since: number | null, now: number) => {
  const m = minutes(since, now);
  return m === null ? text : `${text} · ${m} min`;
};

type Props = {
  waiting: SessionView[];
  working: SessionView[];
  selectedId: string | null;
  now: number;
  onSelect: (sessionId: string) => void;
};

export function Sidebar({ waiting, working, selectedId, now, onSelect }: Props) {
  return (
    <nav className="sidebar" aria-label="Sessions">
      <h2 id="waiting-head">WAITING FOR YOU · {waiting.length}</h2>
      <ul aria-labelledby="waiting-head">
        {waiting.map((s) => (
          <li key={s.sessionId}>
            <button
              type="button"
              className="row"
              aria-current={s.sessionId === selectedId ? "true" : undefined}
              onClick={() => onSelect(s.sessionId)}
            >
              <span className="dot waiting" aria-hidden="true" />
              <span className="row-label">{s.label}</span>
              <span className="row-status">{withMin(s.gateStop ? "Plan gate" : "Your turn", s.statusSince, now)}</span>
            </button>
          </li>
        ))}
      </ul>
      <h2 id="working-head">WORKING · {working.length}</h2>
      {/* No card for these Sessions, so they are not selectable. */}
      <ul aria-labelledby="working-head">
        {working.map((s) => (
          <li key={s.sessionId} className="row">
            <span className="dot working" aria-hidden="true" />
            <span className="row-label">{s.label}</span>
            <span className="row-status">{withMin(s.status === "busy" ? "working" : s.status, s.statusSince, now)}</span>
          </li>
        ))}
      </ul>
    </nav>
  );
}
