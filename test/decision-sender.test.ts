import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sendDecision, wakeMessage, type DecisionInput } from "../src/main/decision-sender";

const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), "cc-test-"));
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

async function input(over: Partial<DecisionInput> = {}): Promise<DecisionInput> {
  const dir = await tmp();
  const planPath = join(dir, "plan.md");
  await writeFile(planPath, "plan v1");
  return {
    sessionId: randomUUID(),
    planPath,
    planSha256: sha("plan v1"),
    decision: "go",
    overrides: [],
    text: null,
    socketPath: join(dir, "none.sock"),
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
