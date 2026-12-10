import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionView } from "../../main/session-types";
import { DecisionCard } from "./DecisionCard";
import { PlanView } from "./PlanView";
import { Sidebar } from "./Sidebar";

export default function App() {
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<"card" | "plan">("card");
  const [now, setNow] = useState(Date.now);
  const backFromPlan = useRef(false);

  useEffect(() => {
    window.api.listSessions().then(setSessions);
    return window.api.onSessionsChanged(setSessions);
  }, []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000); // updates "N min"
    return () => clearInterval(t);
  }, []);

  // Oldest stop first; a Session with no time goes last.
  const waiting = sessions
    .filter((s) => s.gateStop && s.plan)
    .sort((a, b) => (a.statusSince ?? Infinity) - (b.statusSince ?? Infinity));
  const working = sessions.filter((s) => !s.gateStop);
  const selected = waiting.find((s) => s.sessionId === selectedId) ?? waiting[0];

  const select = (id: string) => {
    setSelectedId(id);
    setView("card");
  };
  const back = useCallback(() => {
    backFromPlan.current = true;
    setView("card");
  }, []);
  useEffect(() => {
    if (view === "card" && backFromPlan.current) {
      backFromPlan.current = false;
      document.getElementById("open-plan")?.focus();
    }
  }, [view]);

  return (
    <div className="app">
      <Sidebar waiting={waiting} working={working} selectedId={selected?.sessionId ?? null} now={now} onSelect={select} />
      <main>
        {!selected?.plan ? (
          <p className="empty">Nothing waits for you.</p>
        ) : view === "plan" ? (
          <PlanView markdown={selected.plan.markdown} onBack={back} />
        ) : (
          <DecisionCard session={{ ...selected, plan: selected.plan }} now={now} onOpenPlan={() => setView("plan")} />
        )}
      </main>
    </div>
  );
}
