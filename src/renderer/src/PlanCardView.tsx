import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PlanCard } from "../../main/session-types";
import type { PlanDecisionRequest } from "../../preload/index.d";
import { goBlocked, isOverridden, type CardAction, type CardState } from "./decision-state";
import { ImageChips, usePastedImages } from "./ImageChips";
import { PlanMarkdown } from "./PlanView";

/** "pending" = a send is in flight; "error" = main threw (bad input). A held send is "sent" here; App says held. */
export type PlanStatus = "pending" | "sent" | "unreachable" | "stale" | "in-flight" | "error";

export const PLAN_STATUS_LINE: Record<PlanStatus, string> = {
  pending: "Sending…",
  sent: "Sent",
  unreachable: "Session not reachable",
  stale: "The card changed. Check it again.",
  "in-flight": "A Decision for this Session is still on its way.",
  error: "Could not send the Decision.",
};
export const HELD_LINE = "Waiting for the Session to finish its step";

/** What the Card asks App to send; App adds the session id, the Card id, and the image bytes. */
export type PlanSend = Pick<PlanDecisionRequest, "action" | "model" | "text"> & { overrides: { question: string; answer: string }[] };

type Props = {
  card: PlanCard;
  /** false = the Card is under "No live Session": it only offers Copy reply. */
  live: boolean;
  state: CardState;
  dispatch: (a: CardAction) => void;
  status: PlanStatus | null;
  held: boolean;
  /** The grammar line from an unreachable send. */
  replyText: string | null;
  /** Plan cards in the multi-select. With any, G sends one go for all of them (App checks each Card). */
  selection?: { count: number; onGo: () => void };
  /** A line from App about the selection (a blocked multi-go). */
  note?: string | null;
  onOpenPlan: () => void;
  onSend: (req: PlanSend, images: File[]) => void;
};

export const inTextField = (el: Element | null) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

export function Fact({ name, value }: { name: string; value: string | null }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value ?? <span className="none">none</span>}</dd>
    </div>
  );
}

export function KeyButton({ id, label, k, onClick, disabled, primary }: { id: string; label: string; k: string; onClick: () => void; disabled: boolean; primary?: boolean }) {
  return (
    <button type="button" id={id} className={primary ? "primary" : undefined} disabled={disabled} aria-keyshortcuts={k} onClick={onClick}>
      {label} <kbd aria-hidden="true">{k}</kbd>
    </button>
  );
}

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** The note goes to the Card's one live region (the status line), not to a region of its own. */
export function ReplyButtons({ cardId, onNote }: { cardId: string; onNote: (note: string) => void }) {
  const run = (openWarp: boolean) =>
    window.api.copyReply(cardId, openWarp).then((ok) => onNote(ok ? "Copied" : "Could not copy"), (e) => (console.warn("copy failed", e), onNote("Could not copy")));
  return (
    <>
      <button type="button" id="copy-reply" onClick={() => void run(false)}>
        Copy reply
      </button>
      <button type="button" id="copy-reply-warp" onClick={() => void run(true)}>
        Copy reply and open Warp
      </button>
    </>
  );
}

export function PlanCardView({ card, live, state, dispatch, status, held, replyText, selection, note: selNote, onOpenPlan, onSend }: Props) {
  const textBox = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  const pasted = usePastedImages();
  const locked = status === "sent" || status === "unreachable" || status === "pending" || held;
  const blocked = locked || goBlocked(card, state); // a question with no recommended answer needs an Override first
  const reviseOpen = state.mode !== null; // the Revise text box reuses the reducer's text mode
  const canSend = !locked && !!state.text.trim();
  const overrides = card.openQuestions.flatMap((q, i) => (isOverridden(state, i) ? [{ question: q.question, answer: state.overrides[i].trim() }] : []));

  const multi = (selection?.count ?? 0) > 0;
  const go = (model?: "opus", action: "go" | "manual" = "go") => {
    if (multi && !model && action === "go") return selection!.onGo(); // O, M, R, X act on this Card only
    if (!blocked) onSend({ action, model, text: null, overrides }, []);
  };
  const skip = () => !locked && onSend({ action: "skip", text: null, overrides: [] }, []);
  const openRevise = () => {
    if (locked) return;
    dispatch({ type: "open", mode: "modify" });
    setTimeout(() => textBox.current?.focus()); // after the box renders
  };
  const sendRevise = () => canSend && onSend({ action: "revise", text: state.text, overrides: [] }, pasted.images);

  // Latest handlers for the one window listener.
  const keys = useRef({ go, skip, openRevise, sendRevise, close: () => dispatch({ type: "close" }) });
  useEffect(() => {
    keys.current = { go, skip, openRevise, sendRevise, close: () => dispatch({ type: "close" }) };
  });
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.repeat) return; // a held key must not send twice
      if (e.key === "Escape") return k.close();
      if (e.key === "Enter" && e.metaKey) {
        if (document.activeElement === textBox.current) {
          e.preventDefault();
          k.sendRevise();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || inTextField(document.activeElement)) return; // keys never fire while a text box has focus
      const key = e.key; // case-sensitive: Caps Lock gives "G", which is no shortcut
      if (key === "g") k.go();
      else if (key === "o") k.go("opus");
      else if (key === "m") k.go(undefined, "manual");
      else if (key === "r") {
        e.preventDefault(); // the "r" must not land in the box that opens
        k.openRevise();
      } else if (key === "x") k.skip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live]);

  const line = held ? HELD_LINE : status && PLAN_STATUS_LINE[status];
  return (
    <article className="card" aria-labelledby="card-title">
      <header>
        <div>
          <h1 id="card-title">
            {card.taskId} — {card.taskName}
          </h1>
          <p className="sub">
            Plan card · {card.list}
            {card.taskUrl && (
              <>
                {" · "}
                <a href={card.taskUrl} target="_blank" rel="noreferrer">
                  Task link
                </a>
              </>
            )}
          </p>
        </div>
        <button type="button" id="open-plan" onClick={onOpenPlan}>
          Open full plan
        </button>
      </header>
      <dl className="facts">
        <Fact name="Route" value={card.route} />
        <Fact name="Build model" value={card.buildModel} />
        <Fact name="Size" value={card.size} />
      </dl>
      <Block title="APPROACH">{card.approach ? <div className="markdown"><PlanMarkdown markdown={card.approach} /></div> : <p className="none">none</p>}</Block>
      <Block title="RISKS">{card.risks ? <div className="markdown"><PlanMarkdown markdown={card.risks} /></div> : <p className="none">none</p>}</Block>
      <section>
        <h3>OPEN QUESTIONS · {card.openQuestions.length}</h3>
        {card.openQuestions.length === 0 ? (
          <p className="none">none</p>
        ) : (
          <ul>
            {card.openQuestions.map((q, i) => (
              <li key={i} className="question">
                <p>{q.question}</p>
                {q.recommended === null ? (
                  <p className="recommended none">No recommended answer</p>
                ) : (
                  <p className="recommended">
                    Recommended: {q.recommended}{" "}
                    {isOverridden(state, i) ? <span className="chip overridden">Overridden</span> : <span className="chip">Accepted</span>}
                  </p>
                )}
                {!live ? null : i in state.overrides ? (
                  <label className="override">
                    Your answer
                    <input
                      type="text"
                      autoFocus
                      disabled={locked}
                      value={state.overrides[i]}
                      onChange={(e) => dispatch({ type: "override-set", index: i, value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key !== "Escape") return;
                        e.preventDefault(); // Esc drops this Override only, not the text box too
                        dispatch({ type: "override-drop", index: i });
                      }}
                    />
                  </label>
                ) : (
                  <button type="button" className="override-button" disabled={locked} onClick={() => dispatch({ type: "override-open", index: i })}>
                    Override
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer className="actions">
        {/* Always in the DOM, so a screen reader reads each new status. */}
        <p className="status" role="status">
          {line}
          {note && ` ${note}`}
          {selNote && ` ${selNote}`}
        </p>
        {status === "unreachable" && live && replyText && (
          <div className="buttons">
            <ReplyButtons cardId={card.id} onNote={setNote} />
          </div>
        )}
        {live ? (
          <div className="buttons">
            <KeyButton id="go" label={multi ? `Go ${selection!.count} selected` : "Go"} k="G" onClick={() => go()} disabled={multi ? false : blocked} primary />
            <KeyButton id="go-opus" label="Go with opus" k="O" onClick={() => go("opus")} disabled={blocked} />
            <KeyButton id="go-manual" label="Go manual" k="M" onClick={() => go(undefined, "manual")} disabled={blocked} />
            <KeyButton id="revise" label="Revise" k="R" onClick={() => openRevise()} disabled={locked} />
            <KeyButton id="skip" label="Skip" k="X" onClick={() => skip()} disabled={locked} />
          </div>
        ) : (
          <div className="buttons">
            <ReplyButtons cardId={card.id} onNote={setNote} />
          </div>
        )}
        {live && reviseOpen && (
          <div className="text-box">
            <label htmlFor="revise-text">Your changes to the plan</label>
            <textarea
              id="revise-text"
              ref={textBox}
              rows={4}
              disabled={locked}
              value={state.text}
              onChange={(e) => dispatch({ type: "text", value: e.target.value })}
              onPaste={pasted.onPaste}
            />
            <ImageChips images={pasted.images} note={pasted.note} disabled={locked} onRemove={pasted.remove} />
            <div className="buttons">
              <button type="button" id="send-revise" className="primary" disabled={!canSend} aria-keyshortcuts="Meta+Enter" onClick={sendRevise}>
                Send revision <kbd aria-hidden="true">⌘↩</kbd>
              </button>
              <button type="button" onClick={() => dispatch({ type: "close" })} aria-keyshortcuts="Escape">
                Cancel
              </button>
            </div>
          </div>
        )}
      </footer>
    </article>
  );
}
