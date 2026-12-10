import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanCard, SessionView } from "../../main/session-types";
import type { DecisionRequest, TurnAsk } from "../../preload/index.d";
import { unsentCardCount } from "../../main/card-count";
import { DecisionCard, type CardStatus } from "./DecisionCard";
import { Deck } from "./Deck";
import { buildDeck, deckCards } from "./deck-state";
import { initialState, readImages, reducer, snapshotStays, type CardAction, type CardState } from "./decision-state";
import { PlanCardView, type PlanSend, type PlanStatus } from "./PlanCardView";
import { PlanView } from "./PlanView";
import { TurnCard } from "./TurnCard";

export default function App() {
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [noLive, setNoLive] = useState<PlanCard[]>([]); // Plan cards of Work lists with no live Session
  const [heldIds, setHeldIds] = useState<string[]>([]); // Plan cards whose Wake message waits for the Session
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // The plan view belongs to one Card (its deck key); selecting another shows that Card.
  const [planFor, setPlanFor] = useState<string | null>(null);
  const [planText, setPlanText] = useState<{ key: string; markdown: string } | null>(null); // Plan file text of a Plan card, from main
  const [planStatus, setPlanStatus] = useState<Record<string, { status: PlanStatus; replyText: string | null }>>({});
  const [drafts, setDrafts] = useState<Record<string, CardState>>({}); // Override and Revise drafts, by Card id
  const [now, setNow] = useState(Date.now);
  const backFromPlan = useRef(false);

  // Held Card ids and the "No live Session" Cards come with each Session push.
  const refreshExtras = useCallback(() => {
    Promise.all([window.api.heldCardIds(), window.api.noLiveCards()])
      .then(([held, none]) => {
        setHeldIds(held);
        setNoLive(none);
      })
      .catch((e) => console.warn("card lists failed", e)); // the next push fills them
  }, []);
  useEffect(() => {
    let pushed = false; // a push is newer than the first list, so the list must not overwrite it
    const off = window.api.onSessionsChanged((list) => {
      pushed = true;
      setSessions(list);
      refreshExtras();
    });
    window.api
      .listSessions()
      .then((list) => !pushed && setSessions(list))
      .catch((e) => console.warn("listSessions failed", e)); // the next push fills the list
    refreshExtras();
    return off;
  }, [refreshExtras]);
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

  // The Card Deck: a sent Gate or Turn end card shows from its snapshot; Plan cards always come from the live list.
  const views = sessions.map((s) => (stays(s.sessionId) ? { ...sent[s.sessionId].view, planCards: s.planCards } : s));
  const deck = buildDeck(views, noLive);
  const cards = deckCards(deck);
  const selKey = cards.some((c) => c.card.key === selectedKey) ? selectedKey : (cards[0]?.card.key ?? null);
  const sel = cards.find((c) => c.card.key === selKey) ?? null;
  const selected = sel?.card.kind === "gate" || sel?.card.kind === "turn" ? sel.session : null; // the Session of a Gate or Turn end card

  // Plan card state drops with its Card (a sent Card stays marked until it leaves the deck).
  const planIds = new Set(cards.flatMap((c) => (c.card.plan ? [c.card.key] : [])));
  const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => planIds.has(id)));
  if (Object.keys(planStatus).some((id) => !planIds.has(id))) setPlanStatus(keep);
  if (Object.keys(drafts).some((id) => !planIds.has(id))) setDrafts(keep);
  if (planText && !planIds.has(planText.key)) setPlanText(null);

  // The plan of the shown card changed under it (a rewrite while Jeremy reads): put the line on the new card,
  // and take the new hash as seen. Opening the full plan or a new send clears the line.
  const isWaiting = (id: string) => deck.groups.some((g) => g.session.sessionId === id && g.cards.some((c) => c.kind === "gate"));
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

  const sendPlan = async (sessionId: string, card: PlanCard, req: PlanSend, files: File[]) => {
    const set = (v: { status: PlanStatus; replyText: string | null }) => setPlanStatus((p) => ({ ...p, [card.id]: v }));
    set({ status: "pending", replyText: null }); // locks the Card before the image bytes are read
    try {
      const r = await window.api.sendPlanDecision({
        sessionId, cardIds: [card.id], action: req.action, model: req.model, text: req.text,
        images: await readImages(files), overrides: req.overrides.map((o) => ({ cardId: card.id, ...o })),
      });
      set({ status: r.status === "held" ? "sent" : r.status, replyText: r.status === "unreachable" ? r.replyText : null });
      if (r.status === "held") refreshExtras(); // the Card shows the held line at once
    } catch (e) {
      console.warn("send plan decision failed", e);
      set({ status: "error", replyText: null });
    }
  };
  const draftDispatch = (id: string) => (a: CardAction) => setDrafts((p) => ({ ...p, [id]: reducer(p[id] ?? initialState, a) }));
  const openPlanCardText = (id: string) =>
    window.api.planMarkdown(id).then(
      (markdown) => {
        if (selKeyRef.current !== id) return; // the selection moved while the text loaded
        if (markdown === null) return setPlanStatus((p) => ({ ...p, [id]: { status: "stale", replyText: null } }));
        setPlanText({ key: id, markdown });
        setPlanFor(id);
      },
      (e) => console.warn("planMarkdown failed", e),
    );

  const selKeyRef = useRef(selKey);
  selKeyRef.current = selKey;
  const showPlan = !!sel && planFor === selKey && (sel.card.kind === "gate" || planText?.key === selKey);
  // ↑/↓ move between Cards, except in a text box or in the full plan (where they scroll).
  const nav = useRef({ keys: [] as string[], selKey, showPlan });
  nav.current = { keys: cards.map((c) => c.card.key), selKey, showPlan };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { keys, selKey: at, showPlan: plan } = nav.current;
      if (e.defaultPrevented || plan || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      const next = keys[Math.min(keys.length - 1, Math.max(0, keys.indexOf(at ?? "") + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) setSelectedKey(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const marks: Record<string, string> = {};
  for (const { card, session } of cards) {
    if (card.plan) {
      const st = planStatus[card.key]?.status;
      if (heldIds.includes(card.key)) marks[card.key] = "Held";
      else if (st === "sent") marks[card.key] = "Sent";
      else if (st === "unreachable") marks[card.key] = "Not reachable";
    } else if (session && sent[session.sessionId]) marks[card.key] = "Sent";
  }
  // Same count as the Dock badge: sent and held Plan cards are decided.
  const decided = new Set([...heldIds, ...Object.entries(planStatus).flatMap(([id, p]) => (p.status === "sent" ? [id] : []))]);
  const waiting = unsentCardCount(views, decided);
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
      <Deck deck={deck} selectedKey={selKey} now={now} marks={marks} waiting={waiting} onSelect={setSelectedKey} />
      <main>
        {!sel ? (
          <p className="empty">Nothing waits for you.</p>
        ) : sel.card.plan ? (
          showPlan ? (
            <PlanView markdown={planText!.markdown} onBack={back} />
          ) : (
            <PlanCardView
              key={sel.card.key}
              card={sel.card.plan}
              live={sel.session !== null}
              state={drafts[sel.card.key] ?? initialState}
              dispatch={draftDispatch(sel.card.key)}
              status={planStatus[sel.card.key]?.status ?? null}
              held={heldIds.includes(sel.card.key)}
              replyText={planStatus[sel.card.key]?.replyText ?? null}
              onOpenPlan={() => void openPlanCardText(sel.card.key)}
              onSend={(req, files) => sel.session && void sendPlan(sel.session.sessionId, sel.card.plan!, req, files)}
            />
          )
        ) : !selected ? null : sel.card.kind === "turn" ? (
          <TurnCard
            key={turnKey(selected)}
            session={{ ...selected, lastMessage: selected.lastMessage ?? "" }}
            now={now}
            onAsk={(req, files) => void ask(selected, req, files)}
            status={sent[selected.sessionId]?.status ?? replies[turnKey(selected)] ?? null}
          />
        ) : showPlan ? (
          <PlanView markdown={selected.plan!.markdown} onBack={back} />
        ) : (
          <DecisionCard
            key={`${selected.sessionId}:${selected.plan!.sha256}`}
            session={{ ...selected, plan: selected.plan! }}
            now={now}
            onOpenPlan={() => {
              const key = `${selected.sessionId}:${selected.plan!.sha256}`;
              setReplies(({ [key]: r, ...rest }) => (r === "plan-changed" ? rest : { ...rest, [key]: r })); // read again: clears the line
              setPlanFor(sel.card.key);
            }}
            onSend={(req, files) => void send(selected, req, files)}
            status={
              sent[selected.sessionId]?.status ??
              replies[`${selected.sessionId}:${selected.plan!.sha256}`] ??
              null
            }
          />
        )}
      </main>
    </div>
  );
}
