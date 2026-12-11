import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanCard, ReportCard, SessionView } from "../../main/session-types";
import type { BlockAnswers, DecisionRequest, TurnAsk } from "../../preload/index.d";
import { unsentCardCount } from "../../main/card-count";
import { droppedSelection, groupSelection, selectionOverrides, type Answers } from "./block-state";
import { BlockCard } from "./BlockCard";
import { ContextTail } from "./ContextTail";
import { DecisionCard, type CardStatus } from "./DecisionCard";
import { Deck } from "./Deck";
import { buildDeck, deckCards } from "./deck-state";
import { initialState, readImages, reducer, snapshotStays, type CardAction, type CardState } from "./decision-state";
import { KeyButton, PlanCardView, type PlanSend, type PlanStatus } from "./PlanCardView";
import { PlanView } from "./PlanView";
import { ReportCardView, type ReportSend } from "./ReportCardView";

export default function App() {
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [noLive, setNoLive] = useState<(PlanCard | ReportCard)[]>([]); // Plan and Report cards of Work lists with no live Session
  const [heldIds, setHeldIds] = useState<string[]>([]); // Plan cards whose Wake message waits for the Session
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // The plan view belongs to one Card (its deck key); selecting another shows that Card.
  const [planFor, setPlanFor] = useState<string | null>(null);
  const [planText, setPlanText] = useState<{ key: string; markdown: string } | null>(null); // Plan file text of a Plan card, from main
  const [planStatus, setPlanStatus] = useState<Record<string, { status: PlanStatus; replyText: string | null }>>({});
  const [drafts, setDrafts] = useState<Record<string, CardState>>({}); // Override and Revise drafts, by Card id
  const [now, setNow] = useState(Date.now);
  const backFromPlan = useRef(false);
  const [picked, setPicked] = useState<string[]>([]); // Plan cards in the multi-select, by Card id
  const [selNote, setSelNote] = useState<string | null>(null); // why a multi-go did not send
  const [blockAnswers, setBlockAnswers] = useState<Record<string, Answers>>({}); // Block card answers, by Card key
  const [tail, setTail] = useState<{ key: string; markdown: string | null } | null>(null); // the Context tail pane, for one Card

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
  const views = sessions.map((s) => (stays(s.sessionId) ? { ...sent[s.sessionId].view, planCards: s.planCards, reportCards: s.reportCards } : s));
  const deck = buildDeck(views, noLive);
  const cards = deckCards(deck);
  const selKey = cards.some((c) => c.card.key === selectedKey) ? selectedKey : (cards[0]?.card.key ?? null);
  const sel = cards.find((c) => c.card.key === selKey) ?? null;
  const selected = sel?.card.kind === "gate" || sel?.card.kind === "block" ? sel.session : null; // the Session of a Gate or Turn end card

  // Plan card state drops with its Card (a sent Card stays marked until it leaves the deck).
  const planIds = new Set(cards.flatMap((c) => (c.card.plan || c.card.report ? [c.card.key] : []))); // Plan and Report cards
  const keep = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([id]) => planIds.has(id)));
  if (Object.keys(planStatus).some((id) => !planIds.has(id))) setPlanStatus(keep);
  if (Object.keys(drafts).some((id) => !planIds.has(id))) setDrafts(keep);
  if (planText && !planIds.has(planText.key)) setPlanText(null);
  const liveIds = new Set(deck.groups.flatMap((g) => g.cards.flatMap((c) => (c.plan ? [c.key] : [])))); // "No live Session" Cards cannot go
  if (picked.some((id) => !liveIds.has(id))) setPicked((p) => p.filter((id) => liveIds.has(id)));
  const blockKeys = new Set(cards.flatMap((c) => (c.card.kind === "block" ? [c.card.key] : [])));
  if (Object.keys(blockAnswers).some((k) => !blockKeys.has(k))) setBlockAnswers((p) => Object.fromEntries(Object.entries(p).filter(([k]) => blockKeys.has(k))));
  if (tail && tail.key !== selKey) setTail(null);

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

  // The Card answers a Block card by id and answer only; main builds the Wake message from its own view of the lines.
  const answerBlock = async (view: SessionView, req: Omit<BlockAnswers, "images">) => {
    const key = turnKey(view);
    setReplies((p) => ({ ...p, [key]: "pending" }));
    let status: CardStatus;
    try {
      const r = (await window.api.answerBlock(req)).status;
      status = r === "stale" ? "plan-changed" : r;
    } catch (e) {
      console.warn("answer block failed", e);
      status = "error";
    }
    setReplies((p) => ({ ...p, [key]: status }));
    if (status === "sent") setSent((p) => ({ ...p, [view.sessionId]: { view, status } })); // unreachable: no snapshot, retry allowed
  };

  // One request for one Session: one Card, or several for a multi-select go (overrides name their Card).
  const sendPlan = async (sessionId: string, cards: PlanCard[], req: Omit<PlanSend, "overrides">, overrides: { cardId: string; question: string; answer: string }[], files: File[]) => {
    const set = (v: { status: PlanStatus; replyText: string | null }) => setPlanStatus((p) => ({ ...p, ...Object.fromEntries(cards.map((c) => [c.id, v])) }));
    set({ status: "pending", replyText: null }); // locks the Card before the image bytes are read
    try {
      const r = await window.api.sendPlanDecision({
        sessionId, cardIds: cards.map((c) => c.id), action: req.action, model: req.model, text: req.text,
        images: await readImages(files), overrides,
      });
      set({ status: r.status === "held" ? "sent" : r.status, replyText: r.status === "unreachable" ? r.replyText : null });
      if (r.status === "held") refreshExtras(); // the Card shows the held line at once
    } catch (e) {
      console.warn("send plan decision failed", e);
      set({ status: "error", replyText: null });
    }
  };
  // G with a selection: one plain go per Session. Each Card follows the rule of a single go; one blocked Card blocks all.
  const goSelection = async () => {
    const dropped = droppedSelection(deck, picked);
    if (dropped.length) return setSelNote(`Nothing sent. ${dropped.map((id) => cards.find((c) => c.card.key === id)?.card.plan?.taskId ?? id).join(", ")} can no longer be sent. Press Esc and select again.`);
    const groups = groupSelection(deck, picked);
    const all = groups.flatMap((g) => g.cards);
    if (all.some((c) => planStatus[c.id] || heldIds.includes(c.id))) return setSelNote("A selected Card was already decided. Press Esc and select again.");
    const blocked = all.find((c) => "blocked" in selectionOverrides([c], drafts));
    if (blocked) return setSelNote(`${blocked.taskId} has a question with no recommended answer. Override it, or remove it from the selection.`);
    setSelNote(null);
    setPicked([]);
    // Lock every selected Card before the first await, so a second G cannot send one of them again as a single go.
    setPlanStatus((p) => ({ ...p, ...Object.fromEntries(all.map((c) => [c.id, { status: "pending" as PlanStatus, replyText: null }])) }));
    for (const g of groups) await sendPlan(g.sessionId, g.cards, { action: "go", text: null }, selectionOverrides(g.cards, drafts) as { cardId: string; question: string; answer: string }[], []);
  };
  // A Report card: one request for one Card; main builds the Wake line.
  const sendReport = async (sessionId: string, card: ReportCard, req: ReportSend) => {
    const set = (v: { status: PlanStatus; replyText: string | null }) => setPlanStatus((p) => ({ ...p, [card.id]: v }));
    set({ status: "pending", replyText: null });
    try {
      const r = await window.api.sendReportDecision({ sessionId, cardId: card.id, ...req });
      set({ status: r.status === "held" ? "sent" : r.status, replyText: r.status === "unreachable" ? r.replyText : null });
      if (r.status === "held") refreshExtras();
    } catch (e) {
      console.warn("send report decision failed", e);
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
  const overlay = useRef(false);
  overlay.current = !!tail;
  const toggle = useRef({ plan: null as PlanCard | null, live: false, decided: false });
  toggle.current = {
    plan: sel?.card.plan ?? null,
    live: sel?.session != null,
    decided: !!sel && (!!planStatus[sel.card.key] || heldIds.includes(sel.card.key)),
  };
  const openContext = () => {
    const sessionId = sel?.session?.sessionId;
    if (!sessionId || !selKey) return;
    const key = selKey;
    window.api.contextTail(sessionId).then(
      (markdown) => selKeyRef.current === key && setTail({ key, markdown }),
      (e) => console.warn("contextTail failed", e),
    );
  };
  const ctxOpen = useRef(openContext);
  ctxOpen.current = openContext;
  const fullFile = useRef(() => {});
  fullFile.current = () => {
    if (!sel || tail) return;
    if (sel.card.plan) void openPlanCardText(sel.card.key);
    else if (sel.card.kind === "gate") setPlanFor(sel.card.key);
  };
  // Space acts from the page or a deck row only (a deck row keeps focus after ↑/↓), so Space on another button still presses it.
  // Space, Esc, L, ⌘⇧P: not in a text box, and L and Space not while another view is open.
  const boxOpen = useRef(false); // a text box was open when the key went down (read before the Cards' own listeners close it)
  useEffect(() => {
    const onCapture = () => (boxOpen.current = !!document.querySelector("textarea, input[type=text]"));
    window.addEventListener("keydown", onCapture, true);
    return () => window.removeEventListener("keydown", onCapture, true);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing) return;
      const field = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        return fullFile.current();
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || field) return;
      const t = toggle.current;
      if (overlay.current) return e.key === "Escape" ? setTail(null) : undefined; // Esc closes the Context tail; no other key acts under it
      if (nav.current.showPlan) return; // the plan view owns Esc
      if (e.key === "Escape") return boxOpen.current ? undefined : setPicked((p) => (p.length ? [] : p)); // the Card's own Esc closes its box
      if (e.key === "l") ctxOpen.current();
      else if (e.key === " " && (document.activeElement === document.body || document.activeElement?.matches("nav .row")) && t.plan && t.live && !t.decided) {
        e.preventDefault(); // Space must not also press the focused deck row
        setSelNote(null);
        setPicked((p) => (p.includes(t.plan!.id) ? p.filter((id) => id !== t.plan!.id) : [...p, t.plan!.id]));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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
    if (card.plan || card.report) {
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
      <Deck deck={deck} selectedKey={selKey} now={now} marks={marks} waiting={waiting} picked={picked} onSelect={setSelectedKey} />
      <main>
        {!sel ? (
          <p className="empty">Nothing waits for you.</p>
        ) : tail && tail.key === selKey ? (
          <ContextTail markdown={tail.markdown} onBack={() => setTail(null)} />
        ) : sel.card.report ? (
          <ReportCardView
            key={sel.card.key}
            card={sel.card.report}
            live={sel.session !== null}
            state={drafts[sel.card.key] ?? initialState}
            dispatch={draftDispatch(sel.card.key)}
            status={planStatus[sel.card.key]?.status ?? null}
            held={heldIds.includes(sel.card.key)}
            replyText={planStatus[sel.card.key]?.replyText ?? null}
            onSend={(req) => sel.session && void sendReport(sel.session.sessionId, sel.card.report!, req)}
          />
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
              selection={{ count: picked.length, onGo: () => void goSelection() }}
              note={selNote}
              onSend={(req, files) =>
                sel.session && void sendPlan(sel.session.sessionId, [sel.card.plan!], req, req.overrides.map((o) => ({ cardId: sel.card.key, ...o })), files)
              }
            />
          )
        ) : !selected ? null : sel.card.kind === "block" ? (
          <BlockCard
            key={sel.card.key}
            session={selected}
            now={now}
            answers={blockAnswers[sel.card.key] ?? {}}
            onAnswers={(a) => setBlockAnswers((p) => ({ ...p, [sel.card.key]: a }))}
            onSend={(req) => void answerBlock(selected, req)}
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
        {sel?.session && !showPlan && !(tail && tail.key === selKey) && (
          <footer className="actions context-key">
            <KeyButton id="open-context" label="Context" k="L" onClick={openContext} disabled={false} />
          </footer>
        )}
      </main>
    </div>
  );
}
