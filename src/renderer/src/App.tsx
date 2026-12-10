import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionView } from "../../main/session-types";
import type { DecisionRequest, TurnAsk } from "../../preload/index.d";
import { DecisionCard, type CardStatus } from "./DecisionCard";
import { readImages, snapshotStays } from "./decision-state";
import { PlanView } from "./PlanView";
import { Sidebar } from "./Sidebar";
import { TurnCard } from "./TurnCard";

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

  // A sent card stays (a snapshot of its view) until its Session's status time changes or it exits: a go record clears the
  // Gate stop at once, and an unreachable Session never moves.
  const [sent, setSent] = useState<Record<string, { view: SessionView; status: "sent" | "unreachable" }>>({});
  // Replies and the first plan hash shown, per card (sessionId + ":" + sha256).
  const [replies, setReplies] = useState<Record<string, CardStatus>>({});
  const [seenSha, setSeenSha] = useState<Record<string, string>>({});

  const stays = (id: string) => !!sent[id] && snapshotStays(sent[id].view, sessions.find((s) => s.sessionId === id));
  if (Object.keys(sent).some((id) => !stays(id))) setSent((p) => Object.fromEntries(Object.entries(p).filter(([id]) => stays(id)))); // render-time adjust

  // Gate stops and Turn ends, oldest first; a Session with no time goes last.
  const since = (s: SessionView) => s.statusSince ?? Number.MAX_SAFE_INTEGER;
  const waiting = sessions
    .map((s) => (stays(s.sessionId) ? sent[s.sessionId].view : s))
    .filter((s) => (s.gateStop && s.plan) || s.lastMessage !== null)
    .sort((a, b) => since(a) - since(b));
  const working = sessions.filter((s) => !waiting.some((w) => w.sessionId === s.sessionId)); // a snapshot is not also working
  const selected = waiting.find((s) => s.sessionId === selectedId) ?? waiting[0];

  // The plan of the shown card changed under it (a rewrite while Jeremy reads): put the line on the new card,
  // and take the new hash as seen. Opening the full plan or a new send clears the line.
  const isWaiting = (id: string) => waiting.some((w) => w.sessionId === id);
  if (Object.keys(seenSha).some((id) => !isWaiting(id))) setSeenSha((p) => Object.fromEntries(Object.entries(p).filter(([id]) => isWaiting(id))));
  const shownSha = selected?.plan?.sha256;
  if (selected && shownSha && seenSha[selected.sessionId] !== shownSha) {
    const key = `${selected.sessionId}:${shownSha}`;
    if (seenSha[selected.sessionId]) setReplies((p) => ({ ...p, [key]: p[key] ?? "plan-changed" }));
    setSeenSha((p) => ({ ...p, [selected.sessionId]: shownSha }));
  }

  // The card shows "Sending…" (and locks) before the image bytes are read, so a second press cannot send twice.
  const send = async (view: SessionView, req: Omit<DecisionRequest, "images">, files: File[]) => {
    const key = `${view.sessionId}:${req.planSha256}`;
    setReplies((p) => ({ ...p, [key]: "pending" }));
    let status: CardStatus;
    try {
      status = (await window.api.send({ ...req, images: await readImages(files) })).status;
    } catch (e) {
      console.warn("send failed", e);
      status = "error";
    }
    setReplies((p) => ({ ...p, [key]: status }));
    if (status === "sent" || status === "unreachable") setSent((p) => ({ ...p, [view.sessionId]: { view, status } }));
  };

  // An Ask to a Turn end: replies are keyed by the turn (its status time), so a new turn gets a fresh card.
  const turnKey = (v: SessionView) => `${v.sessionId}:turn:${v.statusSince}`;
  const ask = async (view: SessionView, req: Omit<TurnAsk, "images">, files: File[]) => {
    const key = turnKey(view);
    setReplies((p) => ({ ...p, [key]: "pending" }));
    let status: CardStatus;
    try {
      status = (await window.api.ask({ ...req, images: await readImages(files) })).status;
    } catch (e) {
      console.warn("ask failed", e);
      status = "error";
    }
    setReplies((p) => ({ ...p, [key]: status }));
    if (status === "sent") setSent((p) => ({ ...p, [view.sessionId]: { view, status } })); // unreachable: no snapshot, retry allowed
  };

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
        {!selected ? (
          <p className="empty">Nothing waits for you.</p>
        ) : !selected.plan ? (
          <TurnCard
            key={turnKey(selected)}
            session={{ ...selected, lastMessage: selected.lastMessage ?? "" }}
            now={now}
            onAsk={(req, files) => void ask(selected, req, files)}
            status={sent[selected.sessionId]?.status ?? replies[turnKey(selected)] ?? null}
          />
        ) : showPlan ? (
          <PlanView markdown={selected.plan.markdown} onBack={back} />
        ) : (
          <DecisionCard
            key={`${selected.sessionId}:${selected.plan.sha256}`}
            session={{ ...selected, plan: selected.plan }}
            now={now}
            onOpenPlan={() => {
              const key = `${selected.sessionId}:${selected.plan!.sha256}`;
              setReplies(({ [key]: r, ...rest }) => (r === "plan-changed" ? rest : { ...rest, [key]: r })); // read again: clears the line
              setPlanFor(selected.sessionId);
            }}
            onSend={(req, files) => void send(selected, req, files)}
            status={
              sent[selected.sessionId]?.status ??
              replies[`${selected.sessionId}:${selected.plan.sha256}`] ??
              null
            }
          />
        )}
      </main>
    </div>
  );
}
