import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { PlanCard, SessionView } from "../src/main/session-types";
import { buildDeck, deckCards, goReplyLine } from "../src/renderer/src/deck-state";
import { Deck } from "../src/renderer/src/Deck";
import { initialState } from "../src/renderer/src/decision-state";
import { HELD_LINE, PlanCardView } from "../src/renderer/src/PlanCardView";

const plan = (taskId: string, over: Partial<PlanCard> = {}): PlanCard => ({
  id: `plan:demo:${taskId}:${"a".repeat(64)}`, list: "demo", taskId, taskName: `Task ${taskId}`, taskUrl: "https://tasks.example.com/t/1",
  planPath: "/p.md", sha256: "a".repeat(64), approach: "Do the **thing**.", changes: null, evidence: null, route: "code", buildModel: "sonnet",
  size: "fits", risks: "- Drift.", openQuestions: [{ question: "Round?", recommended: "per cart" }, { question: "Tax?", recommended: null }], ...over,
});
const view = (label: string, since: number | null, over: Partial<SessionView> = {}): SessionView => ({
  pid: 1, sessionId: `00000000-0000-4000-8000-00000000000${label.length}`, cwd: "/w", kind: "interactive", status: "idle", statusSince: since,
  messagingSocketPath: null, label, planPath: "/g.md", gateStop: false, plan: null, lastMessage: null, openDecisions: [], planCards: [], ...over,
});

const now = 100 * 60_000;
const gate = { gateStop: true, plan: { title: "T", summary: null, risks: [], openQuestions: [], recommendations: [], hasFixedSections: true, sha256: "b", markdown: "", mtimeMs: 0 } };

it("groups Cards by Session, oldest first; a Gate card comes before the Plan cards; no Card = Working", () => {
  const a = view("Newer", 90 * 60_000, { planCards: [plan("X-1")] });
  const b = view("Older", 10 * 60_000, { ...gate, planCards: [plan("X-2"), plan("X-3")] });
  const busy = view("Busy", 5 * 60_000, { status: "busy", planCards: [plan("X-4")] });
  const w = view("Idle", 1);
  const deck = buildDeck([a, busy, b, w], [plan("X-9")]);
  expect(deck.groups.map((g) => g.session.label)).toEqual(["Older", "Newer", "Busy"]); // a busy Session has no waiting time: last
  expect(deck.groups[0].cards.map((c) => c.title)).toEqual(["Plan gate", "X-2 — Task X-2", "X-3 — Task X-3"]);
  expect(deck.working.map((s) => s.label)).toEqual(["Idle"]);
  expect(deckCards(deck).map((c) => c.card.title).at(-1)).toBe("X-9 — Task X-9");
  expect(deckCards(deck).at(-1)!.session).toBeNull();
});

it("renders group headers with waiting minutes, the No live Session group, and Working lines", () => {
  const html = renderToStaticMarkup(
    <Deck deck={buildDeck([view("Older", 10 * 60_000, { ...gate, planCards: [plan("X-2")] }), view("Idle", 40 * 60_000)], [plan("X-9")])} selectedKey={null} now={now} marks={{ [plan("X-2").id]: "Sent" }} onSelect={() => {}} />,
  );
  for (const t of ["WAITING FOR YOU · 2", "Older · waiting 90 min", "No live Session", "WORKING · 1", "idle · 60 min", "X-2 — Task X-2", "Sent"]) expect(html).toContain(t);
});

const cardHtml = (over: Partial<Parameters<typeof PlanCardView>[0]> = {}) =>
  renderToStaticMarkup(
    <PlanCardView card={plan("X-1")} live state={initialState} dispatch={() => {}} status={null} held={false} replyText={null} onOpenPlan={() => {}} onSend={() => {}} {...over} />,
  );

it("shows the Plan card sections and key buttons with aria-keyshortcuts", () => {
  const html = cardHtml();
  for (const t of ["X-1 — Task X-1", "Task link", "APPROACH", "<strong>thing</strong>", "Route", "Build model", "Size", "RISKS", "OPEN QUESTIONS · 2", "Accepted", "No recommended answer", "Open full plan"]) expect(html).toContain(t);
  for (const k of ["G", "O", "M", "R", "X"]) expect(html).toContain(`aria-keyshortcuts="${k}"`);
  expect(html.match(/<button[^>]*id="go"[^>]*>/)![0]).toContain("disabled"); // Q2 has no recommended answer
});

it("shows the status lines and locks a sent Card", () => {
  expect(cardHtml({ held: true, status: "sent" })).toContain(HELD_LINE);
  expect(cardHtml({ status: "stale" })).toContain("The card changed. Check it again.");
  const un = cardHtml({ status: "unreachable", replyText: "go X-1 opus" });
  expect(un).toContain("Session not reachable");
  expect(un).toContain("Copy reply");
  expect(cardHtml({ card: plan("X-1", { openQuestions: [] }), status: "sent" }).match(/<button[^>]*id="skip"[^>]*>/)![0]).toContain("disabled");
});

it("a Card with no live Session offers only Copy reply and Open Warp", () => {
  const html = cardHtml({ live: false });
  expect(html).toContain("Copy reply");
  expect(html).toContain("Copy reply and open Warp");
  expect(html).not.toContain('id="go"');
  expect(html).not.toContain("Override</button>");
});

it("builds the go reply line", () => expect(goReplyLine("CLIENTS-101")).toBe("go CLIENTS-101"));
