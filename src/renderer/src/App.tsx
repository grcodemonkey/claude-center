import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionView } from "../../main/session-types";
import { DecisionCard } from "./DecisionCard";
import { PlanView } from "./PlanView";
import { Sidebar } from "./Sidebar";

export default function App() {
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The plan view belongs to one Session; selecting another shows its card.
  const [planFor, setPlanFor] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const backFromPlan = useRef(false);

  useEffect(() => {
    let pushed = false; // a push is newer than the first list, so the list must not overwrite it
    const off = window.api.onSessionsChanged((list) => {
      pushed = true;
      setSessions(list);
    });
    window.api
      .listSessions()
      .then((list) => !pushed && setSessions(list))
      .catch((e) => console.warn("listSessions failed", e)); // the next push fills the list
    return off;
  }, []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000); // updates "N min"
    return () => clearInterval(t);
  }, []);

  // Oldest stop first; a Session with no time goes last.
  const since = (s: SessionView) => s.statusSince ?? Number.MAX_SAFE_INTEGER;
  const waiting = sessions.filter((s) => s.gateStop && s.plan).sort((a, b) => since(a) - since(b));
  const working = sessions.filter((s) => !s.gateStop);
  const selected = waiting.find((s) => s.sessionId === selectedId) ?? waiting[0];

  const showPlan = !!selected && planFor === selected.sessionId;
  const back = useCallback(() => {
    backFromPlan.current = true;
    setPlanFor(null);
  }, []);
  useEffect(() => {
    if (!showPlan && backFromPlan.current) {
      backFromPlan.current = false;
      document.getElementById("open-plan")?.focus();
    }
  }, [showPlan]);

  return (
    <div className="app">
      <Sidebar waiting={waiting} working={working} selectedId={selected?.sessionId ?? null} now={now} onSelect={setSelectedId} />
      <main>
        {!selected?.plan ? (
          <p className="empty">Nothing waits for you.</p>
        ) : showPlan ? (
          <PlanView markdown={selected.plan.markdown} onBack={back} />
        ) : (
          <DecisionCard session={{ ...selected, plan: selected.plan }} now={now} onOpenPlan={() => setPlanFor(selected.sessionId)} />
        )}
      </main>
    </div>
  );
}
