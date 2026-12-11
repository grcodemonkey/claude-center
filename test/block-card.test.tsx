import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { blockCardId } from "../src/main/block-card";
import { answerBlock, blockLines, blockWakeMessage } from "../src/main/decision-sender";
import { contextTailFor, transcriptPath } from "../src/main/session-reader";
import type { OpenDecision, PlanCard, SessionView } from "../src/main/session-types";
import { blockComplete, blockPairs, completesSet, currentLine, droppedSelection, groupSelection, optionAt, selectionOverrides } from "../src/renderer/src/block-state";
import { BlockCard } from "../src/renderer/src/BlockCard";
import { ContextTail } from "../src/renderer/src/ContextTail";
import { buildDeck } from "../src/renderer/src/deck-state";
import { Deck } from "../src/renderer/src/Deck";

const SID = "00000000-0000-4000-8000-000000000009";
const ds: OpenDecision[] = [
  { id: `${SID}:m1:0`, question: "Remove the file store now?", options: ["yes", "no"], recommended: "yes" },
  { id: `${SID}:m1:1`, question: "Which TTL?", options: [], recommended: "15 minutes" },
];
const view = (over: Partial<SessionView> = {}): SessionView => ({
  pid: 1, sessionId: SID, cwd: "/work/iota", kind: "interactive", status: "idle", statusSince: 0, messagingSocketPath: null, label: "Project Iota",
  planPath: "/p.md", gateStop: false, plan: null, lastMessage: "Done.", openDecisions: ds, planCards: [], reportCards: [], ...over,
});
const plan = (taskId: string, openQuestions: PlanCard["openQuestions"] = [{ question: "Round?", recommended: "per cart" }]): PlanCard => ({
  id: `plan:demo:${taskId}:${"a".repeat(64)}`, list: "demo", taskId, taskName: `Task ${taskId}`, taskUrl: null, planPath: "/p.md", sha256: "a".repeat(64),
  approach: null, changes: null, evidence: null, route: null, buildModel: null, size: null, risks: null, openQuestions,
});

it("builds the Block card Wake text from its own lines, with the image line last", () => {
  const lines = blockLines(ds, [{ decisionId: ds[1].id, answer: " 30 minutes " }, { decisionId: ds[0].id, answer: "yes" }]);
  expect(blockWakeMessage(lines)).toBe(
    "Claude Center: Jeremy answered your open decisions.\n1. Remove the file store now? → yes\n2. Which TTL? → 30 minutes",
  );
  expect(blockWakeMessage(lines, ["/a.png"])).toMatch(/\n2\. Which TTL\? → 30 minutes\nIt has 1 image from Jeremy: \/a\.png\. Read each one\.$/);
});

it("refuses a missing, extra, repeated, unknown, or blank answer", () => {
  const ok = { decisionId: ds[0].id, answer: "yes" };
  const two = { decisionId: ds[1].id, answer: "x" };
  expect(() => blockLines(ds, [ok])).toThrow();
  expect(() => blockLines(ds, [ok, ok])).toThrow();
  expect(() => blockLines(ds, [ok, { decisionId: "other", answer: "x" }])).toThrow();
  expect(() => blockLines(ds, [ok, { ...two, answer: "  " }])).toThrow();
  expect(() => blockLines(ds, [ok, { ...two, answer: "a".repeat(65537) }])).toThrow();
  expect(() => blockLines(ds, "no" as never)).toThrow();
});

it("sends one Wake line from the view's questions, and refuses a stale or unknown card", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-blk-"));
  const sock = join(dir, "b.sock");
  let data = "";
  const server = createServer((c) => c.on("data", (d) => (data += d))).listen(sock);
  await new Promise((r) => server.once("listening", r));
  const v = view({ messagingSocketPath: sock });
  const cardId = blockCardId(ds)!;
  expect(cardId).toBe(`block:${SID}:m1`);
  const answers = [{ decisionId: ds[0].id, answer: "no" }, { decisionId: ds[1].id, answer: "15 minutes" }];
  expect(await answerBlock({ sessionId: SID, cardId, answers }, [view({ openDecisions: [], messagingSocketPath: sock })])).toEqual({ status: "not-waiting" });
  const decisions = join(dir, "decisions");
  expect(await answerBlock({ sessionId: SID, cardId: "block:other", answers }, [v], dir, decisions)).toEqual({ status: "stale" });
  expect(existsSync(decisions)).toBe(false); // a refused card writes no record
  expect(await answerBlock({ sessionId: SID, cardId, answers, ...{ question: "evil" } }, [v], dir, decisions)).toEqual({ status: "sent" });
  await new Promise((r) => setTimeout(r, 100));
  server.close();
  const [name] = readdirSync(decisions);
  expect(name).toMatch(new RegExp(`^block-${SID}-\\d+\\.json$`));
  const record = JSON.parse(readFileSync(join(decisions, name), "utf8"));
  expect(record).toMatchObject({ kind: "block", sessionId: SID, cardId, images: [], lines: [{ question: "Remove the file store now?", answer: "no" }, { question: "Which TTL?", answer: "15 minutes" }] });
  expect(JSON.parse(data).message.content).toBe(
    `Claude Center: Jeremy answered your open decisions.\n1. Remove the file store now? → no\n2. Which TTL? → 15 minutes\nDecision record: ${join(decisions, name)}`,
  );
  expect(await answerBlock({ sessionId: SID, cardId, answers }, [view()], dir, decisions)).toEqual({ status: "unreachable" });
});

it("picks the current line, options by number, and knows when every line has an answer", () => {
  expect(currentLine(ds, {}, null)).toBe(0);
  expect(currentLine(ds, { [ds[0].id]: "yes" }, null)).toBe(1);
  expect(currentLine(ds, { [ds[0].id]: "yes" }, 0)).toBe(0);
  expect(currentLine(ds, { [ds[0].id]: "yes", [ds[1].id]: "5" }, null)).toBe(-1); // all answered: the keys do nothing
  expect(optionAt(ds[0], 2)).toBe("no");
  expect(optionAt(ds[0], 3)).toBeNull();
  expect(blockComplete(ds, { [ds[0].id]: "yes", [ds[1].id]: " " })).toBe(false);
  expect(blockPairs(ds, { [ds[0].id]: "yes", [ds[1].id]: " 5 " })).toEqual([{ decisionId: ds[0].id, answer: "yes" }, { decisionId: ds[1].id, answer: "5" }]);
});

it("renders one row per Open decision with options, the recommended mark, and the keys", () => {
  const html = renderToStaticMarkup(<BlockCard session={view()} now={3 * 60000} answers={{ [ds[0].id]: "yes" }} onAnswers={() => {}} onSend={() => {}} onAsk={() => {}} />);
  expect(html).toContain("Project Iota · Your turn");
  expect(html.match(/<li /g)).toHaveLength(2);
  expect(html).toContain("Remove the file store now?");
  expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>yes<span class="chip">Recommended<\/span>/);
  expect(html).toContain("Recommended: 15 minutes"); // a recommendation that is not an option stays visible
  expect(html).toContain("Answer: yes");
  expect(html).toContain("1 of 2 answered");
  expect(html).toContain("⌘⇧O");
  expect(html).toContain('aria-keyshortcuts="Meta+Shift+A"');
  expect(html).not.toContain("<img");
});

it("locks the card after Sent and keeps it open when the Session is not reachable", () => {
  const html = (status: "sent" | "unreachable") =>
    renderToStaticMarkup(<BlockCard session={view()} now={0} answers={{}} onAnswers={() => {}} onSend={() => {}} onAsk={() => {}} status={status} />);
  expect(html("sent")).toContain("Sent");
  expect(html("sent")).toMatch(/<button[^>]*id="ask"[^>]*disabled/);
  expect(html("unreachable")).toContain("Session not reachable");
  expect(html("unreachable")).not.toMatch(/<button[^>]*id="ask"[^>]*disabled/);
});

it("groups a selection by Session in deck order and applies the single-go rule to each Card", () => {
  const a = plan("X-1");
  const b = plan("X-2");
  const c = plan("X-3", [{ question: "Tax?", recommended: null }]);
  const deck = buildDeck([view({ sessionId: "s1", openDecisions: [], lastMessage: null, planCards: [a, b] }), view({ sessionId: "s2", openDecisions: [], lastMessage: null, planCards: [c] })], []);
  const groups = groupSelection(deck, [c.id, b.id, a.id]);
  expect(groups.map((g) => [g.sessionId, g.cards.map((x) => x.taskId)])).toEqual([["s1", ["X-1", "X-2"]], ["s2", ["X-3"]]]);
  expect(selectionOverrides([a, b], { [b.id]: { overrides: { 0: "per line" }, mode: null, text: "" } })).toEqual([{ cardId: b.id, question: "Round?", answer: "per line" }]);
  expect(selectionOverrides([a, c], {})).toEqual({ blocked: c });
  expect(selectionOverrides([c], { [c.id]: { overrides: { 0: "VAT" }, mode: null, text: "" } })).toEqual([{ cardId: c.id, question: "Tax?", answer: "VAT" }]);
});

it("marks a selected Plan card in the deck, for the eye and for a screen reader", () => {
  const a = plan("X-1");
  const deck = buildDeck([view({ openDecisions: [], lastMessage: null, planCards: [a, plan("X-2")] })], []);
  const html = renderToStaticMarkup(<Deck deck={deck} selectedKey={a.id} now={0} marks={{}} waiting={2} picked={[a.id]} onSelect={() => {}} />);
  expect(html.match(/class="row picked"/g)).toHaveLength(1);
  expect(html).toContain("In selection");
  expect(html.match(/✓/g)).toHaveLength(1);
});

it("gives the Context tail only for a Session that has a Card, and reads it by id", () => {
  const home = mkdtempSync(join(tmpdir(), "cc-tail-"));
  const v = view();
  const p = transcriptPath(v.cwd, v.sessionId, home);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify({ type: "assistant", uuid: "m1", message: { content: [{ type: "text", text: "Done. **Next?**" }] } }) + "\n");
  expect(contextTailFor(SID, [v], home)).toBe("Done. **Next?**");
  expect(contextTailFor(SID, [view({ openDecisions: [], lastMessage: null })], home)).toBeNull(); // no Card
  expect(contextTailFor(SID, [view({ openDecisions: [], planCards: [plan("X-1")] })], home)).toBe("Done. **Next?**");
  expect(contextTailFor("nope", [v], home)).toBeNull();
  expect(contextTailFor({ sessionId: SID } as never, [v], home)).toBeNull();
});

it("sends only when an answer completes the set for the first time", () => {
  const one = { [ds[0].id]: "yes" };
  const all = { ...one, [ds[1].id]: "5" };
  expect(completesSet(ds, {}, one)).toBe(false);
  expect(completesSet(ds, one, all)).toBe(true);
  expect(completesSet(ds, all, { ...all, [ds[0].id]: "no" })).toBe(false); // a changed answer does not send again
});

it("names a selected Card that is not in a live group any more", () => {
  const a = plan("X-1");
  const gone = plan("X-9");
  const deck = buildDeck([view({ openDecisions: [], lastMessage: null, planCards: [a] })], [gone]);
  expect(droppedSelection(deck, [a.id, gone.id, "plan:nope"])).toEqual([gone.id, "plan:nope"]);
  expect(droppedSelection(deck, [a.id])).toEqual([]);
});

it("shows Send again only for an answered card that could not send", () => {
  const all = { [ds[0].id]: "yes", [ds[1].id]: "5" };
  const html = (answers: Record<string, string>, status: "unreachable" | "error" | null) =>
    renderToStaticMarkup(<BlockCard session={view()} now={0} answers={answers} onAnswers={() => {}} onSend={() => {}} onAsk={() => {}} status={status} />);
  expect(html(all, "unreachable")).toContain("Send again");
  expect(html(all, "error")).toContain("Send again");
  expect(html(all, null)).not.toContain("Send again");
  expect(html({}, "unreachable")).not.toContain("Send again");
});

it("renders no raw HTML from the Context tail", () => {
  const out = renderToStaticMarkup(<ContextTail markdown={'Hi <script>alert(1)</script>\n\n<img src=x onerror="alert(1)">'} onBack={() => {}} />);
  expect(out).not.toMatch(/<script/i);
  expect(out).not.toMatch(/<img/i);
});
