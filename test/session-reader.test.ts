import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatePlanPath, listSessions, transcriptPath } from "../src/main/session-reader";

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
    put(transcriptPath(cwd, SID, home), ["{partial", ...lines].join("\n"));
  }
  (o.records ?? []).forEach((r, i) =>
    put(join(home, ".claude-center", "decisions", `${SID}-r${i}.json`), JSON.stringify({ decision: "go", sessionId: SID, planPath, planSha256: hash, ...r })),
  );
  return listSessions(home);
}
const stop = (o?: Opts) => view(o)[0].gateStop;
const AFTER = "2026-06-01T00:00:00Z";

describe("listSessions", () => {
  it("idle with an unapproved plan is a Gate stop", () => expect(stop()).toBe(true));
  it("busy is not", () => expect(stop({ status: "busy" })).toBe(false));
  it("a stale pid is dropped", () => expect(view({ pid: 2147483646 })).toEqual([]));
  it("approval after the plan mtime clears it", () => expect(stop({ turns: [{ text: "go", at: AFTER }] })).toBe(false));
  it("approval older than the plan does not", () => expect(stop({ turns: [{ text: "go" }] })).toBe(true));
  it("a peer go does not", () => expect(stop({ turns: [{ text: "hi" }, { text: "go", at: AFTER, origin: "peer" }] })).toBe(true));
  it("a sidechain go does not", () => expect(stop({ turns: [{ text: "hi" }, { text: "go", at: AFTER, sidechain: true }] })).toBe(true));
  it.each(["skip plan", "no plan", "just do it"])("skip words (%s) clear it", (text) =>
    expect(stop({ turns: [{ text, at: AFTER }] })).toBe(false));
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
