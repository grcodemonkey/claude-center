import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatePlanPath, listSessions, readContextTail, transcriptPath } from "../src/main/session-reader";

const CWD = "/work/proj";
const SID = "sess-1";
const PLAN_AT = Date.parse("2026-01-01T00:00:00Z");
const PLAN = "# plan\n";
const hash = createHash("sha256").update(PLAN).digest("hex");

type Opts = {
  status?: string;
  cwd?: string;
  pid?: number;
  name?: string;
  plan?: boolean;
  turns?: { text: string; at?: string; origin?: string; sidechain?: boolean }[] | null;
  records?: object[];
  statusUpdatedAt?: unknown;
  /** Raw records appended to the transcript after the human turns. */
  after?: object[];
};

// Builds a temp HOME with one registry entry, an optional plan, transcript, and records; returns the Gate stop flag.
function view(o: Opts = {}) {
  const home = mkdtempSync(join(tmpdir(), "sr-"));
  const cwd = o.cwd ?? CWD;
  const put = (p: string, body: string) => {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  };
  put(
    join(home, ".claude", "sessions", "1.json"),
    JSON.stringify({ pid: o.pid ?? process.pid, sessionId: SID, cwd, status: o.status ?? "idle", kind: "interactive", name: o.name, statusUpdatedAt: o.statusUpdatedAt }),
  );
  put(join(home, ".claude", "sessions", "1.abc.key"), "{not json"); // a .key file must be ignored
  put(join(home, ".claude", "sessions", "bad.json"), JSON.stringify({ pid: "x" })); // bad shape is hidden
  const planPath = gatePlanPath(cwd, home);
  if (o.plan !== false) {
    put(planPath, PLAN);
    utimesSync(planPath, PLAN_AT / 1000, PLAN_AT / 1000);
  }
  if (o.turns !== null) {
    const lines = (o.turns ?? [{ text: "hello", at: "2025-12-31T00:00:00Z" }]).map((t) =>
      JSON.stringify({
        type: "user",
        origin: { kind: t.origin ?? "human" },
        isSidechain: t.sidechain,
        timestamp: t.at ?? "2025-12-31T00:00:00Z",
        message: { content: t.text },
      }),
    );
    put(transcriptPath(cwd, SID, home), ["{partial", ...lines, ...(o.after ?? []).map((r) => JSON.stringify(r))].join("\n"));
  }
  (o.records ?? []).forEach((r, i) =>
    put(join(home, ".claude-center", "decisions", `${SID}-r${i}.json`), JSON.stringify({ decision: "go", sessionId: SID, planPath, planSha256: hash, ...r })),
  );
  return listSessions(home);
}
const stop = (o?: Opts) => view(o)[0].gateStop;
const AFTER = "2026-06-01T00:00:00Z";
/** A Decisions block: a message ending with it is a Turn end. */
const D = "\n\n## Open decisions\n- Go on? — Recommended: yes";

describe("listSessions", () => {
  it("idle with an unapproved plan is a Gate stop", () => expect(stop()).toBe(true));
  it("busy is not", () => expect(stop({ status: "busy" })).toBe(false));
  it("a stale pid is dropped", () => expect(view({ pid: 2147483646 })).toEqual([]));
  it("approval after the plan mtime clears it", () => expect(stop({ turns: [{ text: "go", at: AFTER }] })).toBe(false));
  it("approval older than the plan does not", () => expect(stop({ turns: [{ text: "go" }] })).toBe(true));
  it("a peer go does not", () => expect(stop({ turns: [{ text: "hi" }, { text: "go", at: AFTER, origin: "peer" }] })).toBe(true));
  it("a sidechain go does not", () => expect(stop({ turns: [{ text: "hi" }, { text: "go", at: AFTER, sidechain: true }] })).toBe(true));
  it("stale plan, typed turn newer, no approval word: Turn end with the last message", () => {
    const v = view({ turns: [{ text: "what is this?", at: AFTER }], after: [{ type: "assistant", uuid: "u-1", message: { content: [{ type: "text", text: "an answer" + D }] } }] })[0];
    expect(v.gateStop).toBe(false);
    expect(v.lastMessage).toBe("an answer" + D);
  });
  it("a typed turn at the plan mtime is not a stop (the gate uses >=)", () =>
    expect(stop({ turns: [{ text: "hmm", at: "2026-01-01T00:00:00Z" }] })).toBe(false));
  it("a typed turn with empty text does not count", () =>
    expect(stop({ turns: [{ text: "hello" }, { text: "  ", at: AFTER }] })).toBe(true));
  it("a peer turn after the plan keeps it a Gate stop (modify rewrite)", () =>
    expect(stop({ turns: [{ text: "hi" }, { text: "change it", at: AFTER, origin: "peer" }] })).toBe(true));
  it("the app is stricter than the gate: a typed turn newer than the plan clears it, whatever the words", () =>
    expect(stop({ turns: [{ text: "hmm", at: AFTER }] })).toBe(false));
  it("a matching go record clears it", () => expect(stop({ records: [{}] })).toBe(false));
  it.each([{ planSha256: "stale" }, { sessionId: "other" }, { decision: "ask" }, { planPath: "/else" }])(
    "a non-matching record %j does not",
    (r) => expect(stop({ records: [r] })).toBe(true),
  );
  it("no human turns is never a stop", () => expect(stop({ turns: [{ text: "go", origin: "peer" }] })).toBe(false));
  it("an unreadable transcript is not a stop", () => expect(stop({ turns: null })).toBe(false));
  it("no plan file is not a stop", () => expect(stop({ plan: false })).toBe(false));
  it("a worktree cwd uses the root plan", () => {
    const cwd = "/work/proj/.claude/worktrees/x";
    expect(gatePlanPath(cwd, "/h")).toBe(gatePlanPath("/work/proj", "/h"));
    expect(stop({ cwd })).toBe(true);
  });
  it("label is the name, else the last folder of cwd", () => {
    expect(view({ name: "my-name" })[0].label).toBe("my-name");
    expect(view()[0].label).toBe("proj");
  });
  it("a Gate stop view carries the plan it read", () => {
    const plan = view()[0].plan;
    expect(plan).toMatchObject({ title: "plan", sha256: hash, markdown: PLAN, mtimeMs: PLAN_AT });
  });
  it("a non-stop view has no plan", () => expect(view({ status: "busy" })[0].plan).toBeNull());
  it("statusSince comes from statusUpdatedAt", () => expect(view({ statusUpdatedAt: 1234 })[0].statusSince).toBe(1234));
  it.each([undefined, "1234", NaN, null])("a missing or bad statusUpdatedAt (%s) gives null", (v) =>
    expect(view({ statusUpdatedAt: v })[0].statusSince).toBeNull());
  it("returns only the one valid session (key and bad files ignored)", () => expect(view()).toHaveLength(1));
});

const said = (text: string, over: object = {}) => ({ type: "assistant", uuid: "u-1", message: { role: "assistant", content: [{ type: "text", text }] }, ...over });
const toolOnly = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } };

describe("lastMessage", () => {
  const turnEnd = (after: object[], o: Opts = {}) => view({ plan: false, after, ...o })[0];
  it("the last text record wins", () => expect(turnEnd([said("first" + D), said("second" + D)]).lastMessage).toBe("second" + D));
  it("sidechain and tool_use-only records are skipped", () =>
    expect(turnEnd([said("main" + D), said("side" + D, { isSidechain: true }), toolOnly]).lastMessage).toBe("main" + D));
  it("a new Session (no assistant record) gives null, so it is not waiting", () => expect(turnEnd([]).lastMessage).toBeNull());
  it("a busy Session gives null", () => expect(turnEnd([said("x")], { status: "busy" }).lastMessage).toBeNull());
  it("a Gate stop gives null", () => {
    const v = view({ after: [said("x")] })[0];
    expect(v.gateStop).toBe(true);
    expect(v.lastMessage).toBeNull();
  });
  it("a missing file gives null", () => expect(readContextTail("/nonexistent/t.jsonl")).toBeNull());
  it("a tail that starts mid-line is safe, and the Context tail is capped at 64 KB", () => {
    const p = join(mkdtempSync(join(tmpdir(), "lm-")), "t.jsonl");
    const big = said("x".repeat(300 * 1024)); // longer than the tail: its cut line is dropped
    writeFileSync(p, [JSON.stringify(big), JSON.stringify(said("é".repeat(40000)))].join("\n"));
    const t = readContextTail(p)!;
    expect(t.startsWith("…é")).toBe(true); // the end is kept, cut on a character boundary
    expect(t).not.toContain("\uFFFD");
    expect(Buffer.byteLength(t)).toBeLessThanOrEqual(64 * 1024 + 3);
    writeFileSync(p, JSON.stringify(big) + "\n" + JSON.stringify(toolOnly));
    expect(readContextTail(p)).toBeNull(); // shortcut: a final message over 256 KB reads as null
  });
  it("a long message keeps its last line", () => {
    const p = join(mkdtempSync(join(tmpdir(), "lm-")), "t.jsonl");
    writeFileSync(p, JSON.stringify(said("intro\n".repeat(15000) + "Should I remove the file store now?")));
    const t = readContextTail(p)!;
    expect(t.startsWith("…")).toBe(true);
    expect(t.endsWith("Should I remove the file store now?")).toBe(true);
  });
  it("stops at the last typed human turn, so an interrupted turn shows no older reply", () => {
    const human = { type: "user", origin: { kind: "human" }, message: { content: "next task" } };
    expect(turnEnd([said("old reply" + D), human, toolOnly]).lastMessage).toBeNull();
    expect(turnEnd([said("old reply" + D), human, said("new reply" + D)]).lastMessage).toBe("new reply" + D);
  });
  it("the Context tail shows every message since the typed turn, oldest first, with a rule between", () => {
    const p = join(mkdtempSync(join(tmpdir(), "lm-")), "t.jsonl");
    const human = { type: "user", origin: { kind: "human" }, message: { content: "next task" } };
    const peer = { type: "user", message: { content: "Wake message" } }; // not typed: does not cut the tail
    writeFileSync(p, [said("old reply"), human, said("draft comment"), toolOnly, peer, said("post it?")].map((r) => JSON.stringify(r)).join("\n"));
    expect(readContextTail(p)).toBe("draft comment\n\n---\n\npost it?");
    expect(turnEnd([said("old reply" + D), human, said("draft"), said("last" + D)]).lastMessage).toBe("last" + D); // the Card still reads only the last message
  });
  it("skips an API error record", () =>
    expect(turnEnd([said("real reply" + D), said("API Error: overloaded", { isApiErrorMessage: true })]).lastMessage).toBe("real reply" + D));
  it("an idle Session whose message has no Decisions block is not a Turn end (it goes under Working)", () => {
    const v = turnEnd([said("Done. Want me to push?")]);
    expect(v.lastMessage).toBeNull();
    expect(v.openDecisions).toEqual([]);
  });
  it("a Turn end carries its Open decisions, with ids from the session id and the message uuid", () => {
    const v = turnEnd([said("Two things." + D + "\n- Push now? — Options: yes / no — Recommended: no", { uuid: "m-1" })]);
    expect(v.openDecisions).toEqual([
      { id: "sess-1:m-1:0", question: "Go on?", options: [], recommended: "yes" },
      { id: "sess-1:m-1:1", question: "Push now?", options: ["yes", "no"], recommended: "no" },
    ]);
    expect(turnEnd([said("x" + D, { uuid: "m-2" })]).openDecisions[0].id).toBe("sess-1:m-2:0");
  });
  it("a message with no uuid is not a Turn end (no stable id)", () =>
    expect(turnEnd([said("x" + D, { uuid: undefined })]).openDecisions).toEqual([]));
  it("a long message keeps its Decisions block: the parse reads the full text, the 16 KB cap applies after", () => {
    const v = turnEnd([said("intro\n".repeat(5000) + D)]);
    expect(v.openDecisions).toHaveLength(1);
    expect(v.lastMessage!.endsWith("— Recommended: yes")).toBe(true);
  });
  it("a Gate stop and a busy Session have no Open decisions", () => {
    expect(view({ after: [said("x" + D)] })[0].openDecisions).toEqual([]);
    expect(turnEnd([said("x" + D)], { status: "busy" }).openDecisions).toEqual([]);
  });
  it("a file that shrinks is read again, not served from the cache", () => {
    const p = join(mkdtempSync(join(tmpdir(), "lm-")), "t.jsonl");
    writeFileSync(p, JSON.stringify(said("a long first reply")));
    expect(readContextTail(p)).toBe("a long first reply");
    writeFileSync(p, JSON.stringify(said("short")));
    expect(readContextTail(p)).toBe("short");
  });
});
