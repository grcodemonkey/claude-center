import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { sendDecision, sendForSession, wakeMessage, type DecisionInput, type DecisionRequest } from "../src/main/decision-sender";
import type { SessionView } from "../src/main/session-types";

let home = "";
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "cc-home-"));
  process.env.HOME = home; // os.homedir() reads HOME on macOS
  await mkdir(join(home, ".claude", "plans"), { recursive: true });
});

// A real, owned socket file nobody listens on: a child listens, then dies without unlinking it.
async function staleSocket(dir: string): Promise<string> {
  const path = join(dir, "stale.sock");
  const child = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(path)},()=>console.log("up"))`]);
  await new Promise((r) => child.stdout.once("data", r));
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  return path;
}

const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), "cc-test-"));
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

async function input(over: Partial<DecisionInput> = {}): Promise<DecisionInput> {
  const dir = await tmp();
  const planPath = join(home, ".claude", "plans", `plan-${randomUUID()}.md`);
  await writeFile(planPath, "plan v1");
  return {
    sessionId: randomUUID(),
    planPath,
    planSha256: sha("plan v1"),
    decision: "go",
    overrides: [],
    text: null,
    socketPath: await staleSocket(dir),
    ...over,
  };
}

it("writes a record with the gate fields and leaves no temp file", async () => {
  const dir = await tmp();
  const i = await input();
  const { recordPath } = await sendDecision(i, dir);
  const r = JSON.parse(await readFile(recordPath, "utf8"));
  expect(r).toMatchObject({ decision: "go", sessionId: i.sessionId, planPath: i.planPath, planSha256: i.planSha256 });
  expect(recordPath).toMatch(new RegExp(`${i.sessionId}-\\d+\\.json$`));
  expect(await readdir(dir)).toEqual([expect.stringMatching(/\.json$/)]);
});

it("matches the gate check, and a changed plan does not", async () => {
  const dir = await tmp();
  const i = await input();
  const { recordPath } = await sendDecision(i, dir);
  const r = JSON.parse(await readFile(recordPath, "utf8"));
  const gate = async (): Promise<boolean> =>
    r.decision === "go" && r.sessionId === i.sessionId && r.planPath === i.planPath &&
    r.planSha256 === createHash("sha256").update(await readFile(i.planPath)).digest("hex");
  expect(await gate()).toBe(true);
  await writeFile(i.planPath, "plan v2");
  expect(await gate()).toBe(false);
});

it("builds the three Wake messages", () => {
  expect(wakeMessage("go", "/r.json", "/p.md")).toBe(
    "Claude Center: Decision record /r.json holds Jeremy's go for /p.md. Read it, apply any overrides, and continue the plan.",
  );
  expect(wakeMessage("ask", "/r.json", "/p.md")).toBe(
    "Claude Center: Decision record /r.json holds a question from Jeremy about /p.md. Read it and answer. Do not change the plan.",
  );
  expect(wakeMessage("modify", "/r.json", "/p.md")).toBe(
    "Claude Center: Decision record /r.json holds changes from Jeremy for /p.md. Read it, revise the plan, and stop at the gate again.",
  );
});

it("sends one Wake line to the Inbox socket", async () => {
  const dir = await tmp();
  const socketPath = join(dir, "s.sock");
  let data = "";
  let done!: () => void;
  const got = new Promise<void>((res) => (done = res));
  await new Promise<void>((listening) => {
    const server = createServer((c) => {
      c.on("data", (d) => (data += d));
      c.on("end", () => {
        server.close();
        done();
      });
    }).listen(socketPath, listening);
  });
  const i = await input({ socketPath });
  const { status, recordPath } = await sendDecision(i, dir);
  await got;
  expect(status).toBe("sent");
  expect(data.endsWith("\n")).toBe(true);
  expect(data.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(data)).toEqual({
    type: "user",
    message: { role: "user", content: wakeMessage("go", recordPath, i.planPath) },
  });
});

it("keeps the record when the socket is unreachable", async () => {
  const dir = await tmp();
  const { status, recordPath } = await sendDecision(await input(), dir);
  expect(status).toBe("unreachable");
  expect(await readFile(recordPath, "utf8")).toContain('"go"');
});

it("refuses bad input and writes no file", async () => {
  const dir = await tmp();
  await expect(sendDecision(await input({ sessionId: "../evil" }), dir)).rejects.toThrow();
  await expect(sendDecision(await input({ decision: "ask", text: " " }), dir)).rejects.toThrow();
  await expect(sendDecision(await input({ planSha256: "abc" }), dir)).rejects.toThrow();
  await expect(sendDecision(await input({ planSha256: sha("x").toUpperCase() }), dir)).rejects.toThrow();
  await expect(sendDecision(await input({ decision: "nope" as never }), dir)).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
});

it("writes ask and modify records, and drops extra renderer keys", async () => {
  for (const decision of ["ask", "modify"] as const) {
    const dir = await tmp();
    const i = { ...(await input({ decision, text: "why?" })), evil: "x" } as DecisionInput;
    const { recordPath } = await sendDecision(i, dir);
    const r = JSON.parse(await readFile(recordPath, "utf8"));
    expect(r.decision).toBe(decision);
    expect(r.text).toBe("why?");
    expect(Object.keys(r).sort()).toEqual(
      ["at", "decision", "overrides", "planPath", "planSha256", "sessionId", "text"],
    );
  }
});

it("rejects unsafe planPath, socketPath, text, and overrides before any write", async () => {
  const dir = await tmp();
  const file = join(dir, "regular");
  await writeFile(file, "x");
  const bad: Partial<DecisionInput>[] = [
    { planPath: join(dir, "outside.md") },
    { planPath: join(home, ".claude", "plans", "..", "x.md") },
    { planPath: join(home, ".claude", "plans", "x.txt") },
    { socketPath: file },
    { socketPath: "relative.sock" },
    { decision: "ask", text: "a".repeat(65537) },
    { overrides: [{ question: "q" } as never] },
    { overrides: "nope" as never },
  ];
  for (const b of bad) await expect(sendDecision(await input(b), dir)).rejects.toThrow();
  expect(await readdir(dir)).toEqual(["regular"]);
});

it("refuses an oversized override list", async () => {
  const dir = await tmp();
  const big = [{ question: "q", answer: "a".repeat(65536) }];
  await expect(sendDecision(await input({ overrides: big }), dir)).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
});

// --- sendForSession: the IPC entry trusts only main's own Session view ---

async function listening(path: string): Promise<{ lines: Promise<string> }> {
  let data = "";
  let done!: (s: string) => void;
  const lines = new Promise<string>((r) => (done = r));
  await new Promise<void>((up) => {
    const server = createServer((c) => {
      c.on("data", (d) => (data += d));
      c.on("end", () => {
        server.close();
        done(data);
      });
    }).listen(path, up);
  });
  return { lines };
}

async function view(over: Partial<SessionView> = {}): Promise<SessionView> {
  const i = await input();
  return {
    pid: 1,
    sessionId: i.sessionId,
    cwd: "/work/alpha",
    kind: "interactive",
    status: "idle",
    statusSince: null,
    messagingSocketPath: null,
    label: "Project Alpha",
    planPath: i.planPath,
    gateStop: true,
    plan: {
      title: null, summary: null, risks: [], openQuestions: [], recommendations: [], hasFixedSections: true,
      sha256: i.planSha256, markdown: "plan v1", mtimeMs: 0,
    },
    ...over,
  };
}

const req = (v: SessionView, over: Partial<DecisionRequest> = {}): DecisionRequest => ({
  sessionId: v.sessionId,
  planSha256: v.plan?.sha256 ?? sha("plan v1"),
  decision: "go",
  overrides: [],
  text: null,
  ...over,
});

it("sendForSession: not-waiting for an unknown id or a Session with no Gate stop, and writes no file", async () => {
  const dir = await tmp();
  const v = await view();
  expect(await sendForSession(req(v, { sessionId: randomUUID() }), [v], dir)).toEqual({ status: "not-waiting" });
  const busy = { ...v, gateStop: false, plan: null };
  expect(await sendForSession(req(v), [busy], dir)).toEqual({ status: "not-waiting" });
  expect(await readdir(dir)).toEqual([]);
});

it("sendForSession: plan-changed for a stale hash, and writes no file", async () => {
  const dir = await tmp();
  const v = await view();
  expect(await sendForSession(req(v, { planSha256: "0".repeat(64) }), [v], dir)).toEqual({ status: "plan-changed" });
  expect(await readdir(dir)).toEqual([]);
});

it("sendForSession: takes planPath and the socket from the view, never from the request", async () => {
  const dir = await tmp();
  const socketPath = join(dir, "s.sock");
  const { lines } = await listening(socketPath);
  const v = await view({ messagingSocketPath: socketPath });
  const evil = { ...req(v), planPath: "/tmp/x.md", socketPath: "/tmp/x.sock" } as DecisionRequest;
  const res = await sendForSession(evil, [v], dir);
  expect(res.status).toBe("sent");
  const recordPath = (res as { recordPath: string }).recordPath;
  const r = JSON.parse(await readFile(recordPath, "utf8"));
  expect(r.planPath).toBe(v.planPath);
  expect(Object.keys(r).sort()).toEqual(["at", "decision", "overrides", "planPath", "planSha256", "sessionId", "text"]);
  expect(JSON.parse(await lines).message.content).toBe(wakeMessage("go", recordPath, v.planPath));
});

it("sendForSession: a Session with no Inbox socket gets the record and unreachable", async () => {
  const dir = await tmp();
  const v = await view({ messagingSocketPath: null });
  const res = await sendForSession(req(v, { decision: "ask", text: "why?" }), [v], dir);
  expect(res.status).toBe("unreachable");
  const r = JSON.parse(await readFile((res as { recordPath: string }).recordPath, "utf8"));
  expect(r).toMatchObject({ decision: "ask", text: "why?", sessionId: v.sessionId });
});

it("sendForSession: a second send for the same Session while the first runs is refused (in-flight)", async () => {
  const dir = await tmp();
  const v = await view();
  const results = await Promise.all([sendForSession(req(v), [v], dir), sendForSession(req(v), [v], dir)]);
  expect(results.map((r) => r.status).sort()).toEqual(["in-flight", "unreachable"]);
  expect(await readdir(dir)).toHaveLength(1);
  // The guard is released after the send ends.
  expect((await sendForSession(req(v), [v], dir)).status).toBe("unreachable");
});

it("sendForSession: refuses a go with text or with an unanswered no-recommendation question, and writes no file", async () => {
  const dir = await tmp();
  const base = await view();
  const v = { ...base, plan: { ...base.plan!, openQuestions: [{ question: "Which terms?", recommended: null }] } };
  await expect(sendForSession(req(v), [v], dir)).rejects.toThrow();
  await expect(sendForSession(req(v, { overrides: [{ question: "Which terms?", answer: " " }] }), [v], dir)).rejects.toThrow();
  const answered = [{ question: "Which terms?", answer: "Terms v2" }];
  await expect(sendForSession(req(v, { overrides: answered, text: "x" }), [v], dir)).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
  expect((await sendForSession(req(v, { overrides: answered }), [v], dir)).status).toBe("unreachable");
});

it("sendForSession: keeps the 64 KB text cap", async () => {
  const dir = await tmp();
  const v = await view();
  await expect(sendForSession(req(v, { decision: "ask", text: "a".repeat(65537) }), [v], dir)).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
});
