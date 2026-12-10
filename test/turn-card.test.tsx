import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { SessionView } from "../src/main/session-types";
import type { CardStatus } from "../src/renderer/src/DecisionCard";
import { TurnCard } from "../src/renderer/src/TurnCard";

const card = (lastMessage: string, status: CardStatus | null = null) => {
  const session = {
    pid: 1, sessionId: "00000000-0000-4000-8000-000000000005", cwd: "/work/zeta", kind: "interactive", status: "idle",
    statusSince: 0, messagingSocketPath: null, label: "Project Zeta", planPath: "/p.md", gateStop: false, plan: null, lastMessage, openDecisions: [], planCards: [],
  } satisfies SessionView;
  return renderToStaticMarkup(<TurnCard session={session} now={3 * 60000} onAsk={() => {}} status={status} />);
};
const askButton = (html: string) => html.match(/<button[^>]*id="ask"[^>]*>/)![0];

it("shows the title, the wait, and the last message as markdown, with no raw HTML", () => {
  const html = card("Done. **Next?**\n\n<img src=x onerror=alert(1)>");
  expect(html).toContain("Project Zeta · Your turn");
  expect(html).toContain("waiting 3 min");
  expect(html).toContain("<strong>Next?</strong>");
  expect(html).not.toContain("<img");
  expect(askButton(html)).toContain('aria-keyshortcuts="Meta+Shift+A"');
  expect(askButton(html)).not.toContain("disabled");
});

it("locks the card after Sent and shows the status line", () => {
  const html = card("Done.", "sent");
  expect(html).toContain("Sent");
  expect(askButton(html)).toContain("disabled");
  expect(html).not.toContain("Copy go and open Warp"); // no Decision, so no go to copy
});

it("uses Turn end words for its status lines, and an unreachable Ask stays open for a retry", () => {
  expect(card("x", "not-waiting")).toContain("This Session is no longer waiting for you.");
  expect(card("x", "in-flight")).toContain("A message for this Session is still on its way.");
  expect(card("x", "error")).toContain("Could not send the message.");
  for (const s of ["not-waiting", "in-flight", "error"] as const) expect(card("x", s)).not.toMatch(/gate|Decision/);
  const html = card("x", "unreachable");
  expect(html).toContain("Session not reachable");
  expect(askButton(html)).not.toContain("disabled");
});
