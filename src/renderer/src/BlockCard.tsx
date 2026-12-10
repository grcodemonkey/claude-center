import { useEffect, useRef, useState } from "react";
import type { SessionView } from "../../main/session-types";
import type { BlockAnswers, TurnAsk } from "../../preload/index.d";
import { blockCardId } from "../../main/block-card";
import { blockComplete, blockPairs, completesSet, currentLine, optionAt, type Answers } from "./block-state";
import { STATUS_LINE, type CardStatus } from "./DecisionCard";
import { ImageChips, usePastedImages } from "./ImageChips";
import { minutes } from "./minutes";

type Props = {
  session: SessionView;
  now: number;
  answers: Answers;
  /** App keeps the answers, so a Card keeps them while Jeremy looks at another Card. */
  onAnswers: (next: Answers) => void;
  /** Called once, when the last line gets its answer. */
  onSend: (req: Omit<BlockAnswers, "images">) => void;
  /** App reads the image bytes and adds them to the request. */
  onAsk: (req: Omit<TurnAsk, "images">, images: File[]) => void;
  status?: CardStatus | null;
};

// An Ask is not a Decision and a Turn end is not a gate: own words for these lines.
const BLOCK_LINE: Record<CardStatus, string> = {
  ...STATUS_LINE,
  "not-waiting": "This Session is no longer waiting for you.",
  "in-flight": "A message for this Session is still on its way.",
  "plan-changed": "The message changed. Check the lines again.",
  error: "Could not send the message.",
};

const inTextField = (el: Element | null) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

/** The Block card: one row per Open decision. It sends when every line has an answer. Ask is another way to answer. */
export function BlockCard({ session, now, answers, onAnswers, onSend, onAsk, status = null }: Props) {
  const ds = session.openDecisions;
  const m = minutes(session.statusSince, now);
  const [picked, setPicked] = useState<number | null>(null);
  const [override, setOverride] = useState<string | null>(null); // decision id whose Override box is open
  const [draft, setDraft] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [text, setText] = useState("");
  const askBox = useRef<HTMLTextAreaElement>(null);
  const pasted = usePastedImages();
  const locked = status === "sent" || status === "pending"; // unreachable stays open, so Jeremy can retry
  const cur = currentLine(ds, answers, picked);
  const done = ds.filter((d) => answers[d.id]?.trim()).length;
  const complete = blockComplete(ds, answers);
  const needsRetry = complete && (status === "unreachable" || status === "error");
  const canAsk = !locked && !!text.trim();

  const request = (a: Answers) => ({ sessionId: session.sessionId, cardId: blockCardId(ds)!, answers: blockPairs(ds, a) });
  const sendAgain = () => !locked && complete && onSend(request(answers)); // a retry sends the stored answers unchanged
  const answer = (id: string, value: string) => {
    if (locked || !value.trim()) return;
    const next = { ...answers, [id]: value.trim() };
    onAnswers(next);
    setPicked(null); // the keys move on to the next line without an answer
    setOverride(null);
    if (completesSet(ds, answers, next)) onSend(request(next));
  };
  const sendAsk = () => canAsk && onAsk({ sessionId: session.sessionId, text }, pasted.images);
  const openAsk = () => {
    setAskOpen(true);
    setTimeout(() => askBox.current?.focus()); // after the box renders
  };
  const openOverride = () => {
    if (locked || !ds[cur]) return;
    setDraft(answers[ds[cur].id] ?? "");
    setOverride(ds[cur].id);
  };

  // Latest handlers for the one window listener.
  const keys = useRef({ answer, sendAsk, sendAgain, openAsk, openOverride, locked, ds, cur });
  useEffect(() => {
    keys.current = { answer, sendAsk, sendAgain, openAsk, openOverride, locked, ds, cur };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.repeat || e.isComposing) return; // a held key must not send twice
      if (e.key === "Escape") {
        setAskOpen(false);
        return setOverride(null);
      }
      const typing = inTextField(document.activeElement);
      if (k.locked) return;
      const d = k.ds[k.cur];
      if (e.metaKey) {
        const key = e.key.toLowerCase();
        if (e.key === "Enter" && document.activeElement === askBox.current) {
          e.preventDefault();
          k.sendAsk();
        } else if (e.key === "Enter") {
          if (!typing) {
            e.preventDefault();
            k.sendAgain();
          }
        } else if (typing && (key === "o" || /^[1-9]$/.test(e.key))) {
          return; // ⌘1–9 and ⌘⇧O leave a focused text box alone
        } else if (e.shiftKey && key === "a") {
          e.preventDefault();
          k.openAsk();
        } else if (e.shiftKey && key === "o") {
          e.preventDefault();
          k.openOverride();
        } else if (!e.shiftKey && /^[1-9]$/.test(e.key)) {
          const o = d && optionAt(d, Number(e.key));
          if (o) {
            e.preventDefault();
            k.answer(d.id, o);
          }
        }
        return;
      }
      if (e.ctrlKey || e.altKey || e.shiftKey || e.key !== "Enter" || inTextField(document.activeElement)) return;
      // ⏎ also activates a focused button, so it accepts only from the page or from the selected deck row.
      const at = document.activeElement;
      if (at && at !== document.body && at.getAttribute("aria-current") !== "true") return;
      if (d?.recommended) {
        e.preventDefault();
        k.answer(d.id, d.recommended);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <article className="card" aria-labelledby="card-title">
      <header>
        <div>
          <h1 id="card-title">{session.label} · Your turn</h1>
          {m !== null && <p className="sub">waiting {m} min</p>}
        </div>
      </header>
      <ol className="block-lines">
        {ds.map((d, i) => {
          const a = answers[d.id]?.trim();
          const isCur = i === cur && !locked;
          return (
            <li key={d.id} className={`question${isCur ? " current" : ""}`} aria-current={isCur ? "true" : undefined}>
              <p onClick={() => !locked && setPicked(i)}>{d.question}</p>
              {d.options.length > 0 && (
                <div className="buttons options">
                  {d.options.map((o, n) => (
                    <button
                      key={o}
                      type="button"
                      className={`option${a === o ? " picked" : ""}`}
                      aria-pressed={a === o}
                      disabled={locked}
                      onClick={() => answer(d.id, o)}
                    >
                      {o}
                      {o === d.recommended && <span className="chip">Recommended</span>}
                      {isCur && n < 9 && <kbd aria-hidden="true">⌘{n + 1}</kbd>}
                    </button>
                  ))}
                </div>
              )}
              {d.recommended && !d.options.includes(d.recommended) && (
                <p className="recommended">
                  Recommended: {d.recommended}{" "}
                  <button type="button" className="override-button" disabled={locked} onClick={() => answer(d.id, d.recommended!)}>
                    Accept {isCur && <kbd aria-hidden="true">⏎</kbd>}
                  </button>
                </p>
              )}
              {d.recommended === null && d.options.length === 0 && <p className="recommended none">No recommended answer</p>}
              {override === d.id ? (
                <label className="override">
                  Your answer
                  <input
                    type="text"
                    id={`override-${i}`}
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.metaKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        answer(d.id, draft);
                      }
                    }}
                  />
                </label>
              ) : (
                <button type="button" className="override-button" disabled={locked} onClick={() => (setPicked(i), setDraft(a ?? ""), setOverride(d.id))}>
                  Override {isCur && <kbd aria-hidden="true">⌘⇧O</kbd>}
                </button>
              )}
              {a && <p className="answer">Answer: {a}</p>}
            </li>
          );
        })}
      </ol>
      <footer className="actions">
        {/* Always in the DOM, so a screen reader reads each new status. */}
        <p className="status" role="status">
          {status ? BLOCK_LINE[status] : `${done} of ${ds.length} answered`}
        </p>
        <div className="buttons">
          {needsRetry && (
            <button type="button" id="send-again" className="primary" aria-keyshortcuts="Meta+Enter" onClick={sendAgain}>
              Send again <kbd aria-hidden="true">⌘↩</kbd>
            </button>
          )}
          <button type="button" id="ask" disabled={locked} aria-keyshortcuts="Meta+Shift+A" onClick={openAsk}>
            Ask <kbd aria-hidden="true">⌘⇧A</kbd>
          </button>
        </div>
        {askOpen && (
          <div className="text-box">
            <label htmlFor="ask-text">Your message for the Session</label>
            <textarea
              id="ask-text"
              ref={askBox}
              rows={4}
              disabled={locked}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={pasted.onPaste}
            />
            <ImageChips images={pasted.images} note={pasted.note} disabled={locked} onRemove={pasted.remove} />
            <div className="buttons">
              <button type="button" id="send-text" className="primary" disabled={!canAsk} aria-keyshortcuts="Meta+Enter" onClick={sendAsk}>
                Send to session <kbd aria-hidden="true">⌘↩</kbd>
              </button>
              <button type="button" onClick={() => setAskOpen(false)} aria-keyshortcuts="Escape">
                Cancel
              </button>
            </div>
          </div>
        )}
      </footer>
    </article>
  );
}
