import type { ReactNode } from "react";
import type { SessionView } from "../../main/session-types";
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

type Props = {
  session: SessionView & { plan: Plan };
  now: number;
  onOpenPlan: () => void;
  /** The actions slot; #8 fills it. */
  actions?: ReactNode;
};

export function DecisionCard({ session, now, onOpenPlan, actions }: Props) {
  const { plan } = session;
  const m = minutes(session.statusSince, now);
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
                    Recommended: {q.recommended} <span className="chip">Accepted</span>
                  </p>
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
      <footer className="actions">{actions}</footer>
    </article>
  );
}
