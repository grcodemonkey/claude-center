import { createHash, randomUUID } from "node:crypto";
import { chmod, lutimes, mkdtemp, readdir, readFile, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import {
  askSession, pruneAttachments, sendDecision, sendForSession, turnWakeMessage, wakeMessage, type DecisionInput, type DecisionRequest, type ImageInput,
} from "../src/main/decision-sender";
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
      ["at", "decision", "images", "overrides", "planPath", "planSha256", "sessionId", "text"],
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
    lastMessage: null,
    openDecisions: [],
    planCards: [],
    reportCards: [],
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
  expect(Object.keys(r).sort()).toEqual(["at", "decision", "images", "overrides", "planPath", "planSha256", "sessionId", "text"]);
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

// --- askSession: an Ask to a Turn end writes no record; the text goes inline in the Wake message ---

const turnView = async (over: Partial<SessionView> = {}): Promise<SessionView> =>
  view({ gateStop: false, plan: null, lastMessage: "Done. Next?", ...over });

it("askSession: sends one line with the text inline, and writes no file in the decisions dir", async () => {
  const dir = await tmp();
  const socketPath = join(dir, "t.sock");
  const { lines } = await listening(socketPath);
  const v = await turnView({ messagingSocketPath: socketPath });
  const decisions = join(home, ".claude-center", "decisions");
  const files = () => readdir(decisions).catch(() => []);
  const before = await files();
  expect(await askSession({ sessionId: v.sessionId, text: "Remove the file store too." }, [v])).toEqual({ status: "sent" });
  const data = await lines;
  expect(data.trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(data)).toEqual({
    type: "user",
    message: { role: "user", content: "Claude Center: a message from Jeremy: Remove the file store too." },
  });
  expect(turnWakeMessage("a\nb")).toBe("Claude Center: a message from Jeremy: a\nb"); // JSON.stringify keeps it one line
  expect(await files()).toEqual(before);
});

it("askSession: refuses a Gate stop, a busy Session, a new Session, and an unknown id as not-waiting", async () => {
  const fresh = await turnView({ lastMessage: null });
  expect(await askSession({ sessionId: fresh.sessionId, text: "hi" }, [fresh])).toEqual({ status: "not-waiting" });
  const stop = await view();
  const busy = await turnView({ status: "busy", lastMessage: null });
  const t = await turnView();
  expect(await askSession({ sessionId: stop.sessionId, text: "hi" }, [stop])).toEqual({ status: "not-waiting" });
  expect(await askSession({ sessionId: busy.sessionId, text: "hi" }, [busy])).toEqual({ status: "not-waiting" });
  expect(await askSession({ sessionId: randomUUID(), text: "hi" }, [t])).toEqual({ status: "not-waiting" });
});

it("askSession: refuses a bad id, blank text, and text over 64 KB", async () => {
  const t = await turnView();
  await expect(askSession({ sessionId: "../evil", text: "hi" }, [t])).rejects.toThrow();
  await expect(askSession({ sessionId: t.sessionId, text: "  " }, [t])).rejects.toThrow();
  await expect(askSession({ sessionId: t.sessionId, text: "a".repeat(65537) }, [t])).rejects.toThrow();
  await expect(askSession({ sessionId: t.sessionId, text: 5 as never }, [t])).rejects.toThrow();
});

it("askSession: a second Ask while the first runs is in-flight; a Session with no socket is unreachable", async () => {
  const dir = await tmp();
  const v = await turnView({ messagingSocketPath: await staleSocket(dir) });
  const results = await Promise.all([askSession({ sessionId: v.sessionId, text: "a" }, [v]), askSession({ sessionId: v.sessionId, text: "b" }, [v])]);
  expect(results.map((r) => r.status).sort()).toEqual(["in-flight", "unreachable"]);
  const noSocket = await turnView();
  expect(await askSession({ sessionId: noSocket.sessionId, text: "a" }, [noSocket])).toEqual({ status: "unreachable" });
});

// --- Attachments: pasted images, checked in main, saved before the record ---

const PNG = (n = 16): ImageInput => ({ type: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(n).fill(1)]) });
const JPEG = (n = 16): ImageInput => ({ type: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, ...Array(n).fill(2)]) });

it("writes each image as a 0600 file in a 0700 attachments dir, and the record lists them", async () => {
  const dir = await tmp();
  const att = join(await tmp(), "attachments");
  const i = await input({ decision: "ask", text: "what is wrong here?", images: [PNG(), JPEG()] } as Partial<DecisionInput>);
  const { recordPath } = await sendDecision(i, dir, att);
  const r = JSON.parse(await readFile(recordPath, "utf8"));
  expect(r.images).toEqual([expect.stringMatching(new RegExp(`^${att}/${i.sessionId}-\\d+-1\\.png$`)), expect.stringMatching(/-2\.jpg$/)]);
  expect((await stat(att)).mode & 0o777).toBe(0o700);
  for (const [n, p] of (r.images as string[]).entries()) {
    expect((await stat(p)).mode & 0o777).toBe(0o600);
    expect(new Uint8Array(await readFile(p))).toEqual([PNG(), JPEG()][n].bytes);
    expect((await stat(p)).mtimeMs).toBeLessThanOrEqual((await stat(recordPath)).mtimeMs); // images before the record
  }
  expect((await readdir(att)).every((n) => !n.endsWith(".tmp"))).toBe(true);
  expect(await readdir(dir)).toEqual([expect.stringMatching(/\.json$/)]); // no image in decisions/
  await chmod(att, 0o755); // a folder that exists is tightened again
  await sendDecision(await input({ decision: "ask", text: "again", images: [PNG()] } as Partial<DecisionInput>), dir, att);
  expect((await stat(att)).mode & 0o777).toBe(0o700);
});

it("refuses 6 images, an image over 5 MB, bytes that do not match the type, a GIF, and images on a go; nothing is written", async () => {
  const dir = await tmp();
  const att = join(await tmp(), "attachments");
  const big = { type: "image/png", bytes: new Uint8Array(5 * 1024 * 1024 + 1) } as ImageInput;
  big.bytes.set(PNG(0).bytes);
  const bad: [string, Partial<DecisionInput>][] = [
    ["six", { images: Array.from({ length: 6 }, () => PNG()) }],
    ["too large", { images: [big] }],
    ["png type, jpeg bytes", { images: [{ type: "image/png", bytes: JPEG().bytes }] }],
    ["gif", { images: [{ type: "image/gif", bytes: new TextEncoder().encode("GIF89a....") } as never] }],
    ["not bytes", { images: [{ type: "image/png", bytes: [0x89, 0x50] } as never] }],
    ["empty", { images: [{ type: "image/png", bytes: new Uint8Array() }] }],
    ["not an array", { images: "x" as never }],
  ];
  for (const [why, b] of bad) {
    await expect(sendDecision(await input({ decision: "ask", text: "x", ...b }), dir, att), why).rejects.toThrow();
  }
  await expect(sendDecision(await input({ images: [PNG()] }), dir, att), "go").rejects.toThrow("a go has no images");
  // A bad record field is refused before an image is written.
  await expect(sendDecision(await input({ decision: "ask", text: " ", images: [PNG()] }), dir, att)).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
  await expect(readdir(att)).rejects.toThrow(); // never made
  // Exactly 5 images of exactly 5 MB are accepted.
  const max = { type: "image/png", bytes: new Uint8Array(5 * 1024 * 1024) } as ImageInput;
  max.bytes.set(PNG(0).bytes);
  const ok = await sendDecision(await input({ decision: "modify", text: "x", images: Array(5).fill(max) }), dir, att);
  expect(JSON.parse(await readFile(ok.recordPath, "utf8")).images).toHaveLength(5);
});

it("names the images in the Wake message; with no images the text stays as it was", () => {
  expect(wakeMessage("ask", "/r.json", "/p.md", [])).toBe(wakeMessage("ask", "/r.json", "/p.md"));
  expect(wakeMessage("ask", "/r.json", "/p.md", ["/a/1.png", "/a/2.jpg"])).toBe(
    "Claude Center: Decision record /r.json holds a question from Jeremy about /p.md. Read it and answer. Do not change the plan." +
      " It has 2 images from Jeremy: /a/1.png, /a/2.jpg. Read each one.",
  );
  expect(wakeMessage("modify", "/r.json", "/p.md", ["/a/1.png"])).toMatch(/stop at the gate again\. It has 1 image from Jeremy: \/a\/1\.png\. Read each one\.$/);
  expect(turnWakeMessage("look", [])).toBe("Claude Center: a message from Jeremy: look");
  expect(turnWakeMessage("look", ["/a/1.png"])).toBe("Claude Center: a message from Jeremy: look\n\nIt has 1 image from Jeremy: /a/1.png. Read each one.");
});

it("sendForSession: passes the images through to the record and the Wake message", async () => {
  const dir = await tmp();
  const att = join(await tmp(), "attachments");
  const socketPath = join(dir, "i.sock");
  const { lines } = await listening(socketPath);
  const v = await view({ messagingSocketPath: socketPath });
  const res = await sendForSession(req(v, { decision: "ask", text: "see this", images: [PNG()] }), [v], dir, att);
  const recordPath = (res as { recordPath: string }).recordPath;
  const r = JSON.parse(await readFile(recordPath, "utf8"));
  expect(r.images).toHaveLength(1);
  expect(JSON.parse(await lines).message.content).toBe(wakeMessage("ask", recordPath, v.planPath, r.images));
  const quiet = await view();
  await expect(sendForSession(req(quiet, { images: [PNG()] }), [quiet], dir, att)).rejects.toThrow("a go has no images");
});

it("askSession: saves the images and names them in the Wake message; refusals write nothing", async () => {
  const dir = await tmp();
  const att = join(await tmp(), "attachments");
  const socketPath = join(dir, "ti.sock");
  const { lines } = await listening(socketPath);
  const v = await turnView({ messagingSocketPath: socketPath });
  expect(await askSession({ sessionId: v.sessionId, text: "this one", images: [JPEG()] }, [v], att)).toEqual({ status: "sent" });
  const [name] = await readdir(att);
  expect(name).toMatch(new RegExp(`^${v.sessionId}-\\d+-1\\.jpg$`));
  expect((await stat(join(att, name))).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await lines).message.content).toBe(turnWakeMessage("this one", [join(att, name)]));

  const att2 = join(await tmp(), "attachments");
  const t = await turnView();
  await expect(askSession({ sessionId: t.sessionId, text: "x", images: [{ type: "image/jpeg", bytes: PNG().bytes }] }, [t], att2)).rejects.toThrow();
  await expect(askSession({ sessionId: t.sessionId, text: "x", images: Array(6).fill(PNG()) }, [t], att2)).rejects.toThrow();
  expect(await askSession({ sessionId: t.sessionId, text: "x", images: [PNG()] }, [t], att2)).toEqual({ status: "unreachable" }); // no socket
  const busy = await turnView({ lastMessage: null });
  expect(await askSession({ sessionId: busy.sessionId, text: "x", images: [PNG()] }, [busy], att2)).toEqual({ status: "not-waiting" });
  await expect(readdir(att2)).rejects.toThrow(); // never made

  // An unreachable socket after the write: the Attachments are deleted, so a retry leaves no orphans.
  const att3 = join(await tmp(), "attachments");
  const stale = await turnView({ messagingSocketPath: await staleSocket(await tmp()) });
  expect(await askSession({ sessionId: stale.sessionId, text: "x", images: [PNG(), JPEG()] }, [stale], att3)).toEqual({ status: "unreachable" });
  expect(await readdir(att3)).toEqual([]);
});

it("prunes only Attachments older than 7 days, and a missing dir is no error", async () => {
  const att = await tmp();
  const now = Date.now();
  const day = 24 * 3600_000;
  for (const [name, age] of [["old.png", 8 * day], ["edge.png", 7 * day - 60_000], ["new.jpg", day]] as const) {
    await writeFile(join(att, name), "x");
    const t = new Date(now - age);
    await utimes(join(att, name), t, t);
  }
  // An old link to a new file: the link goes, its target stays.
  const target = join(await tmp(), "keep.png");
  await writeFile(target, "x");
  await symlink(target, join(att, "link.png"));
  const old = new Date(now - 8 * day);
  await utimes(target, new Date(now), new Date(now));
  await lutimes(join(att, "link.png"), old, old);
  await pruneAttachments(att, 7 * day, now);
  expect((await readdir(att)).sort()).toEqual(["edge.png", "new.jpg"]);
  expect(await readFile(target, "utf8")).toBe("x");
  await expect(pruneAttachments(join(att, "missing"))).resolves.toBeUndefined();
});
