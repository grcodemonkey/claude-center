import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { releaseHeld, sendPlanDecision } from "../../src/main/card-sender";
import { parsePlanCard } from "../../src/main/work-list-reader";
import { sendWake } from "../../src/main/decision-sender";
import { parseSession, transcriptPath } from "../../src/main/session-reader";
import type { Session, SessionView } from "../../src/main/session-types";

const run = promisify(execFile);
const home = homedir();
let cwd = "";
const shortIds: string[] = [];

async function findSession(sessionId: string): Promise<Session | null> {
  const dir = join(home, ".claude", "sessions");
  for (const f of await readdir(dir).catch(() => [])) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = parseSession(JSON.parse(await readFile(join(dir, f), "utf8")));
      if (s?.sessionId.startsWith(sessionId)) return s;
    } catch {
      /* half-written file: try again on the next poll */
    }
  }
  return null;
}

async function waitFor<T>(what: string, ms: number, probe: () => Promise<T | null | false>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

afterAll(async () => {
  // process.kill is not enough: the daemon revives a killed --bg Session. claude stop ends it for good.
  for (const id of shortIds) await run("claude", ["stop", id]).catch((e) => console.warn(`claude stop ${id} failed; stop it by hand`, e));
  if (cwd && !process.env.CC_LIVE_CWD) await rm(cwd, { recursive: true, force: true }); // the transcript stays: Claude Code owns it
});

it("wake-message-reaches-session", async () => {
  // claude --bg refuses an untrusted folder, and a fresh temp folder is always untrusted.
  // CC_LIVE_CWD = an empty folder you accepted the trust prompt in once (run `claude` there).
  const fixed = process.env.CC_LIVE_CWD;
  cwd = fixed ?? (await mkdtemp(join(tmpdir(), "cc-live-")));
  const { stdout } = await run("claude", ["--bg", "--model", "haiku", "Reply with the single word OK."], { cwd });
  // stdout is "backgrounded · <8 hex chars>": a short id, the start of the full session id.
  const id = stdout.match(/backgrounded\s\S+\s([0-9a-f]{8})\b/i)?.[1];
  if (!id) throw new Error(`no session id in claude --bg stdout:\n${stdout}`);
  shortIds.push(id);

  await waitFor(`a registry file for ${id}`, 30_000, () => findSession(id));
  const idle = await waitFor("status idle", 60_000, async () => {
    const s = await findSession(id);
    return s?.status === "idle" ? s : null;
  });
  expect(idle.messagingSocketPath).toBeTruthy();

  expect(await sendWake(idle.messagingSocketPath!, "Claude Center integration test: reply OK.")).toBe("sent");
  await waitFor("status busy", 10_000, async () => (await findSession(id))?.status === "busy");

  // The registry cwd may be the real path of the temp folder (/var vs /private/var).
  const lines = (await readFile(transcriptPath(idle.cwd, idle.sessionId, home), "utf8")).split("\n").filter(Boolean);
  const peer = lines
    .map((l) => JSON.parse(l) as { type?: string; origin?: { kind?: string } })
    .find((r) => r.type === "user" && r.origin?.kind === "peer");
  expect(peer, "a user record with origin.kind peer").toBeTruthy();
});

// Spike rule end to end: a busy Session gets the record at once and the Wake message only after it leaves busy.
it("plan-decision-held-while-busy-then-sent", async () => {
  cwd = process.env.CC_LIVE_CWD ?? (await mkdtemp(join(tmpdir(), "cc-live-")));
  const prompt = "Run the Bash command `sleep 25` in the foreground, then reply with the single word DONE.";
  const { stdout } = await run("claude", ["--bg", "--model", "haiku", prompt], { cwd });
  const id = stdout.match(/backgrounded\s\S+\s([0-9a-f]{8})\b/i)?.[1];
  if (!id) throw new Error(`no session id in claude --bg stdout:\n${stdout}`);
  shortIds.push(id);
  const busy = await waitFor("status busy", 60_000, async () => {
    const s = await findSession(id);
    return s?.status === "busy" ? s : null;
  });

  // An invented Plan card in a temp Work list (no real files).
  const root = await mkdtemp(join(tmpdir(), "cc-live-wl-"));
  const planPath = join(root, "CLIENTS-101-plan.md");
  await writeFile(planPath, "# CLIENTS-101 — Invented task\n\n## Approach\nDo it.\n");
  const card = parsePlanCard(await readFile(planPath), "live", planPath)!;
  const view = (s: Session): SessionView =>
    ({ ...s, label: "live", planPath: "", gateStop: false, plan: null, lastMessage: null, openDecisions: [], planCards: [card], reportCards: [] }) as unknown as SessionView;
  const decisions = join(root, "decisions");
  await mkdir(decisions);

  const res = await sendPlanDecision({ sessionId: busy.sessionId, cardIds: [card.id], action: "skip" }, [view(busy)], decisions, join(root, "att"));
  expect(res.status).toBe("held");
  expect(await readdir(decisions)).toHaveLength(1);

  const idle = await waitFor("status idle", 90_000, async () => {
    const s = await findSession(id);
    return s && (s.status === "idle" || s.status === "shell") ? s : null;
  });
  releaseHeld([view(idle)]); // what the main process does on each new Session view
  const peer = await waitFor("a peer user record with the skip line", 15_000, async () => {
    const lines = (await readFile(transcriptPath(idle.cwd, idle.sessionId, home), "utf8")).split("\n").filter(Boolean);
    return lines.map((l) => JSON.parse(l) as { type?: string; origin?: { kind?: string } }).find((r) => r.type === "user" && r.origin?.kind === "peer");
  });
  expect(peer).toBeTruthy();
  await rm(root, { recursive: true, force: true });
});
