import type { Deck as DeckData, DeckCard } from "./deck-state";
import { minutes } from "./minutes";

const withMin = (text: string, since: number | null, now: number) => {
  const m = minutes(since, now);
  return m === null ? text : `${text} · ${m} min`;
};

type Props = {
  deck: DeckData;
  selectedKey: string | null;
  now: number;
  /** A short mark per Card key ("Sent", "Held"); a sent Card stays marked until it leaves the deck. */
  marks: Record<string, string>;
  /** Keys of the Plan cards in the multi-select. */
  picked?: readonly string[];
  /** The "Waiting for you" count (unsentCardCount). */
  waiting: number;
  onSelect: (key: string) => void;
};

export function Deck({ deck, selectedKey, now, marks, waiting, onSelect, picked = [] }: Props) {
  const row = (c: DeckCard, label: string | null) => (
    <li key={c.key}>
      <button type="button" className={picked.includes(c.key) ? "row picked" : "row"} aria-current={c.key === selectedKey ? "true" : undefined} onClick={() => onSelect(c.key)}>
        <span className="dot waiting" aria-hidden="true" />
        <span className="row-label">
          {label && <span className="visually-hidden">{label}: </span>}
          {c.title}
        </span>
        {picked.includes(c.key) && (
          <span className="pick">
            <span aria-hidden="true">✓</span>
            <span className="visually-hidden"> In selection</span>
          </span>
        )}
        {marks[c.key] && <span className="row-status">{marks[c.key]}</span>}
      </button>
    </li>
  );
  return (
    <nav className="sidebar" aria-label="Card Deck">
      <h2 id="waiting-head">WAITING FOR YOU · {waiting}</h2>
      {deck.groups.map((g, i) => {
        const idle = g.session.status === "idle" || g.session.status === "shell";
        const m = minutes(g.session.statusSince, now);
        return (
          <section key={g.session.sessionId} aria-labelledby={`group-${i}`}>
            <h3 id={`group-${i}`} className="group-head">
              {idle && m !== null ? `${g.session.label} · waiting ${m} min` : g.session.label}
            </h3>
            <ul>{g.cards.map((c) => row(c, g.session.label))}</ul>
          </section>
        );
      })}
      {deck.noLive.length > 0 && (
        <section aria-labelledby="no-live-head">
          <h3 id="no-live-head" className="group-head">No live Session</h3>
          <ul>{deck.noLive.map((c) => row(c, null))}</ul>
        </section>
      )}
      <h2 id="working-head">WORKING · {deck.working.length}</h2>
      {/* No Card for these Sessions, so they are not selectable. */}
      <ul aria-labelledby="working-head">
        {deck.working.map((s) => (
          <li key={s.sessionId} className="row">
            <span className="dot working" aria-hidden="true" />
            <span className="row-label">{s.label}</span>
            <span className="row-status">{withMin(s.status === "busy" ? "working" : s.status, s.statusSince, now)}</span>
          </li>
        ))}
      </ul>
    </nav>
  );
}
