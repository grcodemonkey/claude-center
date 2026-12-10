import { useEffect, useRef, useState } from "react";
import type { ReportCard } from "../../main/session-types";
import type { ReportDecisionRequest } from "../../preload/index.d";
import type { CardAction, CardState } from "./decision-state";
import { Block, Fact, HELD_LINE, inTextField, KeyButton, PLAN_STATUS_LINE, ReplyButtons, type PlanStatus } from "./PlanCardView";
import { PlanMarkdown } from "./PlanView";

/** What the Card asks App to send; App adds the session id and the Card id. */
export type ReportSend = Pick<ReportDecisionRequest, "action" | "text">;

type Props = {
  card: ReportCard;
  /** false = the Card is under "No live Session": it only offers Copy reply. */
  live: boolean;
  /** The reducer's `modify` mode is the post-with-edits box, `ask` is the fix box. */
  state: CardState;
  dispatch: (a: CardAction) => void;
  status: PlanStatus | null;
  held: boolean;
  replyText: string | null;
  onSend: (req: ReportSend) => void;
};

const Link = ({ href, children }: { href: string | null; children: string }) =>
  href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span className="none">none</span>
  );

export function ReportCardView({ card, live, state, dispatch, status, held, replyText, onSend }: Props) {
  const textBox = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  const locked = status === "sent" || status === "unreachable" || status === "pending" || held;
  const mode = state.mode; // "modify" = post with edits, "ask" = fix PR
  const canSend = !locked && !!state.text.trim();

  const post = () => !locked && mode === null && onSend({ action: "post", text: null }); // P with a box open would drop the typed words
  const open = (m: "modify" | "ask") => {
    if (locked) return;
    if (mode !== null && mode !== m) dispatch({ type: "text", value: "" }); // edits must not go out as a fix note, or the reverse
    dispatch({ type: "open", mode: m });
    setTimeout(() => textBox.current?.focus()); // after the box renders
  };
  const sendBox = () => canSend && onSend({ action: mode === "ask" ? "fix" : "post", text: state.text });

  const keys = useRef({ post, open, sendBox, close: () => dispatch({ type: "close" }) });
  useEffect(() => {
    keys.current = { post, open, sendBox, close: () => dispatch({ type: "close" }) };
  });
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.repeat) return;
      if (e.key === "Escape") return k.close();
      if (e.key === "Enter" && e.metaKey) {
        if (document.activeElement === textBox.current) {
          e.preventDefault();
          k.sendBox();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || inTextField(document.activeElement)) return; // keys never fire while a text box has focus
      if (e.key === "p") k.post();
      else if (e.key === "e" || e.key === "f") {
        e.preventDefault(); // the letter must not land in the box that opens
        k.open(e.key === "e" ? "modify" : "ask");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live]);

  const line = held ? HELD_LINE : status && PLAN_STATUS_LINE[status];
  return (
    <article className="card" aria-labelledby="card-title">
      <header>
        <div>
          <h1 id="card-title">{card.title.startsWith(card.taskId) ? card.title : `${card.taskId} — ${card.title}`}</h1>
          <p className="sub">Report card · {card.list}</p>
        </div>
      </header>
      <dl className="facts">
        <div>
          <dt>Task link</dt>
          <dd><Link href={card.taskUrl}>Open task</Link></dd>
        </div>
        <div>
          <dt>PR link</dt>
          <dd><Link href={card.prUrl}>Open PR</Link></dd>
        </div>
        <Fact name="Merge state" value={card.mergeState} />
      </dl>
      <Block title={`EVIDENCE · ${card.evidence.length}`}>
        {card.evidence.length === 0 ? (
          <p className="none">none</p>
        ) : (
          <ul>{card.evidence.map((p) => <li key={p}><code>{p}</code></li>)}</ul>
        )}
      </Block>
      {card.timeEntry && <Block title="TIME ENTRY"><p>{card.timeEntry}</p></Block>}
      <Block title="REPORT">
        <div className="markdown"><PlanMarkdown markdown={card.markdown.replace(/^\s*# .*\n?/, "")} /></div>
      </Block>
      <footer className="actions">
        <p className="status" role="status">
          {line}
          {note && ` ${note}`}
        </p>
        {(!live || (status === "unreachable" && replyText)) && (
          <div className="buttons">
            <ReplyButtons cardId={card.id} onNote={setNote} />
          </div>
        )}
        {live && (
          <div className="buttons">
            <KeyButton id="post" label="Post" k="P" onClick={post} disabled={locked} primary />
            <KeyButton id="post-edits" label="Post with edits" k="E" onClick={() => open("modify")} disabled={locked} />
            <KeyButton id="fix-pr" label="Fix PR" k="F" onClick={() => open("ask")} disabled={locked} />
          </div>
        )}
        {live && mode !== null && (
          <div className="text-box">
            <label htmlFor="report-text">{mode === "ask" ? "What to fix in the PR" : "Your edits to the comment"}</label>
            <textarea id="report-text" ref={textBox} rows={4} disabled={locked} value={state.text} onChange={(e) => dispatch({ type: "text", value: e.target.value })} />
            <div className="buttons">
              <button type="button" id="send-report" className="primary" disabled={!canSend} aria-keyshortcuts="Meta+Enter" onClick={sendBox}>
                {mode === "ask" ? "Send fix note" : "Post with edits"} <kbd aria-hidden="true">⌘↩</kbd>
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
