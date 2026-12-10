import { PlanMarkdown } from "./PlanView";

/** The Context tail pane: the end of the Session's last assistant message, as safe markdown. App closes it on Esc (one long-lived key listener). */
export function ContextTail({ markdown, onBack }: { markdown: string | null; onBack: () => void }) {
  return (
    <article className="plan-view" aria-label="Context tail">
      <button type="button" id="back-to-card" autoFocus onClick={onBack}>
        Back to card
      </button>
      <div className="markdown">{markdown === null ? <p className="none">This Session has no message to show.</p> : <PlanMarkdown markdown={markdown} />}</div>
    </article>
  );
}
