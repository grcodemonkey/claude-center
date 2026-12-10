import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ReportCard, SessionView } from "../src/main/session-types";
import { Deck } from "../src/renderer/src/Deck";
import { buildDeck, deckCards } from "../src/renderer/src/deck-state";
import { initialState } from "../src/renderer/src/decision-state";
import { HELD_LINE } from "../src/renderer/src/PlanCardView";
import { ReportCardView } from "../src/renderer/src/ReportCardView";

const card = (over: Partial<ReportCard> = {}): ReportCard => ({
  id: `report:demo:X-1:${"a".repeat(64)}`, list: "demo", taskId: "X-1", title: "X-1 — Gift wrap", reportPath: "/r.md", sha256: "a".repeat(64),
  markdown: "# X-1 — Gift wrap\n\nDraft **comment** <script>alert(1)</script>", taskUrl: "https://tasks.example.com/t/1", prUrl: "https://git.example.com/pull/2",
  mergeState: "merged", evidence: ["/tmp/a.png"], timeEntry: "1 hour — Added gift wrap", ...over,
});
const html = (over: Partial<Parameters<typeof ReportCardView>[0]> = {}) =>
  renderToStaticMarkup(<ReportCardView card={card()} live state={initialState} dispatch={() => {}} status={null} held={false} replyText={null} onSend={() => {}} {...over} />);

it("shows title, links, merge state, evidence paths, time entry, rendered report, and the three keys", () => {
  const h = html();
  for (const t of ["X-1 — Gift wrap", "Report card", 'href="https://tasks.example.com/t/1"', 'href="https://git.example.com/pull/2"', "merged", "EVIDENCE · 1", "/tmp/a.png", "1 hour — Added gift wrap", "<strong>comment</strong>"])
    expect(h).toContain(t);
  for (const k of ['aria-keyshortcuts="P"', 'aria-keyshortcuts="E"', 'aria-keyshortcuts="F"']) expect(h).toContain(k);
  expect(h.match(/<h1/g)).toHaveLength(1); // the report's own "# " title is not shown twice
  expect(h).not.toContain("<script>"); // raw HTML is text, never markup
  expect(h).not.toContain("report-text"); // no text box until E or F
});

it("E and F show the text box; sent, held, and unreachable lock the keys; No live Session offers Copy reply only", () => {
  expect(html({ state: { ...initialState, mode: "modify" } })).toContain("Your edits to the comment");
  expect(html({ state: { ...initialState, mode: "ask" } })).toContain("What to fix in the PR");
  expect(html({ status: "sent" })).toMatch(/id="post"[^>]*disabled/);
  expect(html({ held: true })).toContain(HELD_LINE);
  expect(html({ status: "unreachable", replyText: "post X-1" })).toContain("Copy reply and open Warp");
  const none = html({ live: false });
  expect(none).toContain("Copy reply");
  expect(none).not.toContain('id="post"');
});

it("the deck lists a Report card with its Session and under No live Session", () => {
  const v = { pid: 1, sessionId: "s1", cwd: "/w", kind: "interactive", status: "idle", statusSince: 0, messagingSocketPath: null, label: "Alpha", planPath: "", gateStop: false, plan: null, lastMessage: null, openDecisions: [], planCards: [], reportCards: [card()] } as SessionView;
  const orphan = card({ id: `report:o:X-2:${"b".repeat(64)}`, taskId: "X-2", title: "Archive", list: "o" });
  const deck = buildDeck([v], [orphan]);
  expect(deckCards(deck).map((c) => c.card.title)).toEqual(["X-1 — Gift wrap", "X-2 — Archive"]);
  expect(deckCards(deck).map((c) => c.card.kind)).toEqual(["report", "report"]);
  expect(renderToStaticMarkup(<Deck deck={deck} selectedKey={null} now={0} marks={{}} waiting={1} onSelect={() => {}} />)).toContain("X-2 — Archive");
});
