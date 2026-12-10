import { useEffect } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Plan text is written by Claude, so it is untrusted. Safe by default: no rehype-raw (react-markdown turns raw
// HTML into text), and the default urlTransform drops javascript: and data: URLs. Links open with
// target=_blank, so the main process routes them to the browser and never loads them in this window.
export function PlanMarkdown({ markdown }: { markdown: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
      }}
    >
      {markdown}
    </Markdown>
  );
}

export function PlanView({ markdown, onBack }: { markdown: string; onBack: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);
  return (
    <article className="plan-view" aria-label="Full plan">
      <button type="button" id="back-to-card" autoFocus onClick={onBack}>
        Back to card
      </button>
      <div className="markdown">
        <PlanMarkdown markdown={markdown} />
      </div>
    </article>
  );
}
