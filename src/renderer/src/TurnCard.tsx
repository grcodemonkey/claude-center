import { useEffect, useRef, useState } from "react";
import type { SessionView } from "../../main/session-types";
import type { TurnAsk } from "../../preload/index.d";
import { STATUS_LINE, type CardStatus } from "./DecisionCard";
import { ImageChips, usePastedImages } from "./ImageChips";
import { minutes } from "./minutes";
import { PlanMarkdown } from "./PlanView";

type Props = {
  session: SessionView & { lastMessage: string };
  now: number;
  /** App reads the image bytes and adds them to the request. */
  onAsk: (req: Omit<TurnAsk, "images">, images: File[]) => void;
  status?: CardStatus | null;
};

// An Ask is not a Decision and a Turn end is not a gate: own words for these three lines.
const TURN_LINE: Record<CardStatus, string> = {
  ...STATUS_LINE,
  "not-waiting": "This Session is no longer waiting for you.",
  "in-flight": "A message for this Session is still on its way.",
  error: "Could not send the message.",
};

/** The card of a Turn end: the last assistant message and an Ask box. */
export function TurnCard({ session, now, onAsk, status = null }: Props) {
  const m = minutes(session.statusSince, now);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const textBox = useRef<HTMLTextAreaElement>(null);
  const pasted = usePastedImages();
  const locked = status === "sent" || status === "pending"; // unreachable stays open, so Jeremy can retry
  const canSend = !locked && !!text.trim();

  const send = () => canSend && onAsk({ sessionId: session.sessionId, text }, pasted.images);
  const openBox = () => {
    setOpen(true);
    setTimeout(() => textBox.current?.focus()); // after the box renders
  };

  // Latest handlers for the one window listener.
  const keys = useRef({ send, openBox, locked });
  useEffect(() => {
    keys.current = { send, openBox, locked };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.repeat) return; // a held key must not send twice
      if (e.key === "Escape") return setOpen(false);
      if (!e.metaKey || k.locked) return;
      if (e.key === "Enter" && document.activeElement === textBox.current) {
        e.preventDefault();
        k.send();
      } else if (e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        k.openBox();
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
      <div className="markdown">
        <PlanMarkdown markdown={session.lastMessage} />
      </div>
      <footer className="actions">
        {/* Always in the DOM, so a screen reader reads each new status. */}
        <p className="status" role="status">
          {status && TURN_LINE[status]}
        </p>
        <div className="buttons">
          <button type="button" id="ask" disabled={locked} aria-keyshortcuts="Meta+Shift+A" onClick={openBox}>
            Ask <kbd aria-hidden="true">⌘⇧A</kbd>
          </button>
        </div>
        {open && (
          <div className="text-box">
            <label htmlFor="ask-text">Your message for the Session</label>
            <textarea
              id="ask-text"
              ref={textBox}
              rows={4}
              disabled={locked}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={pasted.onPaste}
            />
            <ImageChips images={pasted.images} note={pasted.note} disabled={locked} onRemove={pasted.remove} />
            <div className="buttons">
              <button type="button" id="send-text" className="primary" disabled={!canSend} aria-keyshortcuts="Meta+Enter" onClick={send}>
                Send to session <kbd aria-hidden="true">⌘↩</kbd>
              </button>
              <button type="button" onClick={() => setOpen(false)} aria-keyshortcuts="Escape">
                Cancel
              </button>
            </div>
          </div>
        )}
      </footer>
    </article>
  );
}
