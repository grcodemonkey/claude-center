import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { SessionView } from "../src/main/session-types";
import { DecisionCard, type CardStatus } from "../src/renderer/src/DecisionCard";
import { ImageChips } from "../src/renderer/src/ImageChips";

type Q = { question: string; recommended: string | null };
const card = (openQuestions: Q[], status: CardStatus | null = null) => {
  const session = {
    pid: 1, sessionId: "00000000-0000-4000-8000-000000000001", cwd: "/work/alpha", kind: "interactive", status: "idle",
    statusSince: null, messagingSocketPath: null, label: "Project Alpha", planPath: "/p.md", gateStop: true,
    plan: { title: "Plan", summary: null, risks: [], openQuestions, recommendations: [], hasFixedSections: true, sha256: "a".repeat(64), markdown: "", mtimeMs: 0 },
    lastMessage: null,
    openDecisions: [],
    planCards: [],
    reportCards: [],
  } satisfies SessionView;
  return renderToStaticMarkup(<DecisionCard session={session} now={0} onOpenPlan={() => {}} onSend={() => {}} status={status} />);
};
const goButton = (html: string) => html.match(/<button[^>]*id="go"[^>]*>/)![0];

it("shows Go with recommendations, Accepted chips, and the actions", () => {
  const html = card([{ question: "How long?", recommended: "15 minutes" }]);
  expect(html).toContain("Go with recommendations");
  expect(html).toContain('<span class="chip">Accepted</span>');
  expect(html).toContain("Override");
  expect(html).toContain("Ask a question");
  expect(html).toContain("Modify");
  expect(goButton(html)).not.toContain("disabled");
  expect(goButton(html)).toContain('aria-keyshortcuts="Meta+Enter"');
});

it("disables Go for a question with no recommended answer", () => {
  expect(goButton(card([{ question: "Which terms?", recommended: null }]))).toContain("disabled");
});

it("shows the status line and locks a sent card", () => {
  const html = card([{ question: "How long?", recommended: "15 minutes" }], "unreachable");
  expect(html).toContain("Session not reachable");
  expect(html).toContain("Copy go and open Warp");
  expect(goButton(html)).toContain("disabled");
  expect(card([], "plan-changed")).toContain("The plan changed after you read it. Read it again, then decide.");
});

it("shows a chip with a thumbnail and a remove button per pasted image, and the refusal line", () => {
  const files = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.jpg", { type: "image/jpeg" })];
  const html = renderToStaticMarkup(<ImageChips images={files} note="Only PNG and JPEG images can be pasted." disabled={false} onRemove={() => {}} />);
  expect(html.match(/class="image-chip"/g)).toHaveLength(2);
  expect(html).toMatch(/<img src="blob:[^"]+" alt=""\/>/);
  expect(html).toContain('aria-label="Remove image 1"');
  expect(html).toContain('aria-label="Remove image 2"');
  expect(html).toContain('role="status">Only PNG and JPEG images can be pasted.</p>');
  const none = renderToStaticMarkup(<ImageChips images={[]} note={null} disabled={false} onRemove={() => {}} />);
  expect(none).not.toContain("image-chip");
  expect(renderToStaticMarkup(<ImageChips images={files} note={null} disabled onRemove={() => {}} />)).toContain("disabled");
});
