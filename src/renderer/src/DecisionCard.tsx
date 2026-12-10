import { useEffect, useReducer, useRef, type ReactNode } from "react";
import type { SessionView } from "../../main/session-types";
import type { DecisionRequest, SendResult } from "../../preload/index.d";
import { goBlocked, goLabel, initialState, isOverridden, overrideCount, reducer, toRequest } from "./decision-state";
import { ImageChips, usePastedImages } from "./ImageChips";
import { minutes } from "./minutes";

type Plan = NonNullable<SessionView["plan"]>;

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h3>
        {title} · {count}
      </h3>
      {count === 0 ? <p className="none">none</p> : <ul>{children}</ul>}
    </section>
  );
}

/** "pending" = a send is in flight; "error" = main threw (bad input). */
export type CardStatus = SendResult["status"] | "pending" | "error";

export const STATUS_LINE: Record<CardStatus, string> = {
  pending: "Sending…",
  sent: "Sent",
  unreachable: "Session not reachable",
  "plan-changed": "The plan changed after you read it. Read it again, then decide.",
  "not-waiting": "This Session no longer waits at the gate.",
  "in-flight": "A Decision for this Session is still on its way.",
  error: "Could not send the Decision.",
};

type Props = {
  session: SessionView & { plan: Plan };
  now: number;
  onOpenPlan: () => void;
  /** App reads the image bytes and adds them to the request. */
  onSend: (req: Omit<DecisionRequest, "images">, images: File[]) => void;
  /** The reply to the last send, or "plan-changed" when the plan changed under the card. */
  status?: CardStatus | null;
};

const inTextField = (el: Element | null) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

export function DecisionCard({ session, now, onOpenPlan, onSend, status = null }: Props) {
  const { plan } = session;
  const m = minutes(session.statusSince, now);
  const [state, dispatch] = useReducer(reducer, initialState);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const pasted = usePastedImages();
  // Sent, unreachable, and in flight: this card is done.
  const locked = status === "sent" || status === "unreachable" || status === "pending";
  const blocked = locked || goBlocked(plan, state);
  const canSend = !locked && !!state.text.trim();

  const go = () => !blocked && onSend(toRequest(session, state, "go"), []); // a go has no images
  const sendText = () => canSend && state.mode && onSend(toRequest(session, state, state.mode), pasted.images);
  const open = (mode: "ask" | "modify") => {
    dispatch({ type: "open", mode });
    setTimeout(() => textBox.current?.focus()); // after the box renders
  };

  // Latest handlers for the one window listener.
  const keys = useRef({ go, sendText, open, close: () => dispatch({ type: "close" }), locked });
  useEffect(() => {
    keys.current = { go, sendText, open, close: () => dispatch({ type: "close" }), locked };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.repeat) return; // a held key must not send twice
      if (e.key === "Escape") return k.close();
      if (!e.metaKey || k.locked) return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (document.activeElement === textBox.current) k.sendText();
        else if (!inTextField(document.activeElement)) k.go();
      } else if (e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        k.open("ask");
      } else if (e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        k.open("modify");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <article className="card" aria-labelledby="card-title">
      <header>
        <div>
          <h1 id="card-title">
            {session.label} · {plan.title ?? "Untitled plan"}
          </h1>
          <p className="sub">Plan gate{m === null ? "" : ` · waiting ${m} min`}</p>
        </div>
        <button type="button" id="open-plan" onClick={onOpenPlan}>
          Open full plan
        </button>
      </header>
      {plan.summary && <p className="summary">{plan.summary}</p>}
      {plan.hasFixedSections ? (
        <>
          <Section title="RISKS" count={plan.risks.length}>
            {plan.risks.map((r, i) => (
              <li key={i} className="risk">
                <span className={`dot ${r.level}`} aria-hidden="true" />
                <span className="visually-hidden">{r.level} risk: </span>
                {r.text}
              </li>
            ))}
          </Section>
          <Section title="OPEN QUESTIONS" count={plan.openQuestions.length}>
            {plan.openQuestions.map((q, i) => (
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
                {i in state.overrides ? (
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
          </Section>
          <Section title="RECOMMENDATIONS" count={plan.recommendations.length}>
            {plan.recommendations.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </Section>
        </>
      ) : (
        <p className="none">Plan has no fixed sections</p>
      )}
      <footer className="actions">
        {/* Always in the DOM, so a screen reader reads each new status. */}
        <p className="status" role="status">
          {status && STATUS_LINE[status]}
          {status === "unreachable" && (
            <button type="button" onClick={() => window.api.copyGoAndOpenWarp().catch((e) => console.warn("open Warp failed", e))}>
              Copy go and open Warp
            </button>
          )}
        </p>
        <div className="buttons">
          <button type="button" id="go" className="primary" disabled={blocked} aria-keyshortcuts="Meta+Enter" onClick={go}>
            {goLabel(overrideCount(state))} <kbd aria-hidden="true">⌘↩</kbd>
          </button>
          <button type="button" id="ask" disabled={locked} aria-keyshortcuts="Meta+Shift+A" onClick={() => open("ask")}>
            Ask a question <kbd aria-hidden="true">⌘⇧A</kbd>
          </button>
          <button type="button" id="modify" disabled={locked} aria-keyshortcuts="Meta+Shift+M" onClick={() => open("modify")}>
            Modify <kbd aria-hidden="true">⌘⇧M</kbd>
          </button>
        </div>
        {state.mode && (
          <div className="text-box">
            <label htmlFor="decision-text">{state.mode === "ask" ? "Your question for the Session" : "Your changes to the plan"}</label>
            <textarea
              id="decision-text"
              ref={textBox}
              rows={4}
              disabled={locked}
              value={state.text}
              onChange={(e) => dispatch({ type: "text", value: e.target.value })}
              onPaste={pasted.onPaste}
            />
            <ImageChips images={pasted.images} note={pasted.note} disabled={locked} onRemove={pasted.remove} />
            <div className="buttons">
              <button type="button" id="send-text" className="primary" disabled={!canSend} aria-keyshortcuts="Meta+Enter" onClick={sendText}>
                Send to session <kbd aria-hidden="true">⌘↩</kbd>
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
