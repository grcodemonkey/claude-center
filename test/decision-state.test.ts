import { describe, expect, it } from "vitest";
import {
  addImages, goBlocked, goLabel, initialState, isOverridden, overrideCount, pastedFiles, readImages, reducer, snapshotStays, toRequest, type CardAction,
} from "../src/renderer/src/decision-state";

const plan = {
  sha256: "a".repeat(64),
  openQuestions: [
    { question: "How long is a link valid?", recommended: "15 minutes" },
    { question: "Keep the fallback?", recommended: "no" },
    { question: "Which terms text?", recommended: null },
  ],
};
const session = { sessionId: "00000000-0000-4000-8000-000000000001", plan };
const run = (...actions: CardAction[]) => actions.reduce(reducer, initialState);

it("labels Go by the number of Overrides", () => {
  expect(goLabel(0)).toBe("Go with recommendations");
  expect(goLabel(1)).toBe("Go with 1 override");
  expect(goLabel(2)).toBe("Go with 2 overrides");
});

describe("reducer", () => {
  it("opens, sets, blanks, and drops an Override", () => {
    let s = run({ type: "override-open", index: 0 });
    expect(0 in s.overrides).toBe(true);
    expect(isOverridden(s, 0)).toBe(false); // an open, empty field is still Accepted
    s = reducer(s, { type: "override-set", index: 0, value: "30 minutes" });
    expect(isOverridden(s, 0)).toBe(true);
    expect(overrideCount(s)).toBe(1);
    s = reducer(s, { type: "override-set", index: 0, value: "  " });
    expect(isOverridden(s, 0)).toBe(false);
    expect(overrideCount(s)).toBe(0);
    s = reducer(s, { type: "override-drop", index: 0 });
    expect(0 in s.overrides).toBe(false);
  });

  it("opens and closes the text box and keeps the text", () => {
    const s = run({ type: "open", mode: "modify" }, { type: "text", value: "use 30 minutes" }, { type: "close" });
    expect(s).toEqual({ overrides: {}, mode: null, text: "use 30 minutes" });
  });
});

it("blocks Go while a question with no recommended answer has no Override", () => {
  expect(goBlocked(plan, initialState)).toBe(true);
  expect(goBlocked(plan, run({ type: "override-set", index: 2, value: " " }))).toBe(true);
  expect(goBlocked(plan, run({ type: "override-set", index: 2, value: "v2 terms" }))).toBe(false);
  expect(goBlocked({ openQuestions: plan.openQuestions.slice(0, 2) }, initialState)).toBe(false);
});

it("builds the request: blank Overrides dropped, text null for go", () => {
  const s = run(
    { type: "override-set", index: 0, value: " 30 minutes " },
    { type: "override-set", index: 1, value: "" },
    { type: "text", value: "why?" },
  );
  expect(toRequest(session, s, "go")).toEqual({
    sessionId: session.sessionId,
    planSha256: plan.sha256,
    decision: "go",
    overrides: [{ question: "How long is a link valid?", answer: "30 minutes" }],
    text: null,
  });
  expect(toRequest(session, s, "ask")).toMatchObject({ decision: "ask", text: "why?" });
  expect(toRequest(session, s, "modify")).toMatchObject({ decision: "modify", text: "why?", overrides: [{ answer: "30 minutes" }] });
});

it("keeps a Sent snapshot only while its Session is idle at the same plan", () => {
  const snap = { plan: { sha256: "a" }, statusSince: 1 };
  expect(snapshotStays(snap, { status: "idle", statusSince: 1, plan: null })).toBe(true); // go cleared the Gate stop
  expect(snapshotStays(snap, { status: "idle", statusSince: 1, plan: { sha256: "a" } })).toBe(true); // ask to an unreachable Session
  expect(snapshotStays(snap, { status: "idle", statusSince: 1, plan: { sha256: "b" } })).toBe(false); // new Gate stop after Modify
  expect(snapshotStays(snap, { status: "busy", statusSince: 1, plan: null })).toBe(false);
  expect(snapshotStays(snap, undefined)).toBe(false); // exited
});

it("drops the snapshot when the status time changed while idle", () => {
  const snap = { plan: { sha256: "a" }, statusSince: 1 };
  expect(snapshotStays(snap, { status: "idle", statusSince: 2, plan: null })).toBe(false); // a busy turn between two reads
});

describe("pasted images", () => {
  const file = (type: string, size = 10) => new File([new Uint8Array(size)], "x", { type });

  it("adds PNG and JPEG, refuses other types, files over 5 MB, and a 6th image", () => {
    const [png, jpg] = [file("image/png"), file("image/jpeg")];
    expect(addImages([], [png, jpg])).toEqual({ images: [png, jpg], refused: null });
    expect(addImages([png], [file("image/gif")])).toEqual({ images: [png], refused: "Only PNG and JPEG images can be pasted." });
    expect(addImages([], [file("image/png", 5 * 1024 * 1024 + 1)]).refused).toBe("An image must be 5 MB or less.");
    expect(addImages([], [file("image/png", 5 * 1024 * 1024)]).images).toHaveLength(1);
    const r = addImages(Array(4).fill(png), [png, jpg]);
    expect(r.images).toHaveLength(5);
    expect(r.refused).toBe("You can send at most 5 images.");
  });

  it("takes no files from a text paste, so the paste is not blocked", () => {
    const png = new File(["x"], "a.png", { type: "image/png" });
    const files = [png] as unknown as FileList;
    expect(pastedFiles(null)).toEqual([]);
    expect(pastedFiles({ files: [] as unknown as FileList, types: ["text/plain"] })).toEqual([]);
    expect(pastedFiles({ files, types: ["Files", "text/plain"] })).toEqual([]); // text wins, files ignored
    expect(pastedFiles({ files, types: ["Files"] })).toEqual([png]);
  });

  it("reads the bytes at send time; the request of a go has no images", async () => {
    const f = new File([new Uint8Array([0x89, 0x50])], "a.png", { type: "image/png" });
    expect(await readImages([f])).toEqual([{ type: "image/png", bytes: new Uint8Array([0x89, 0x50]) }]);
    expect(toRequest(session, initialState, "go")).not.toHaveProperty("images");
  });
});
