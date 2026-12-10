import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { sendWake } from "../../src/main/decision-sender";
import { parseSession, transcriptPath } from "../../src/main/session-reader";
import type { Session } from "../../src/main/session-types";

const run = promisify(execFile);
const home = homedir();
let cwd = "";
let pid: number | null = null;

async function findSession(sessionId: string): Promise<Session | null> {
  const dir = join(home, ".claude", "sessions");
  for (const f of await readdir(dir).catch(() => [])) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = parseSession(JSON.parse(await readFile(join(dir, f), "utf8")));
      if (s?.sessionId === sessionId) return s;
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
  if (pid) {
    console.log(`stopping throwaway Session pid ${pid}`);
    try {
      process.kill(pid);
    } catch {
      /* already gone */
    }
  }
  if (cwd && !process.env.CC_LIVE_CWD) await rm(cwd, { recursive: true, force: true }); // the transcript stays: Claude Code owns it
});

it("wake-message-reaches-session", async () => {
  // claude --bg refuses an untrusted folder, and a fresh temp folder is always untrusted.
  // CC_LIVE_CWD = an empty folder you accepted the trust prompt in once (run `claude` there).
  const fixed = process.env.CC_LIVE_CWD;
  cwd = fixed ?? (await mkdtemp(join(tmpdir(), "cc-live-")));
  const { stdout } = await run("claude", ["--bg", "--model", "haiku", "Reply with the single word OK."], { cwd });
  // The stdout format is undocumented: take the first UUID, and fail with the raw output.
  const id = stdout.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (!id) throw new Error(`no session id in claude --bg stdout:\n${stdout}`);

  const first = await waitFor(`a registry file for ${id}`, 30_000, () => findSession(id));
  pid = first.pid;
  console.log(`throwaway Session pid ${pid}`);
  const idle = await waitFor("status idle", 60_000, async () => {
    const s = await findSession(id);
    return s?.status === "idle" ? s : null;
  });
  expect(idle.messagingSocketPath).toBeTruthy();

  expect(await sendWake(idle.messagingSocketPath!, "Claude Center integration test: reply OK.")).toBe("sent");
  await waitFor("status busy", 10_000, async () => (await findSession(id))?.status === "busy");

  // The registry cwd may be the real path of the temp folder (/var vs /private/var).
  const lines = (await readFile(transcriptPath(idle.cwd, id, home), "utf8")).split("\n").filter(Boolean);
  const peer = lines
    .map((l) => JSON.parse(l) as { type?: string; origin?: { kind?: string } })
    .find((r) => r.type === "user" && r.origin?.kind === "peer");
  expect(peer, "a user record with origin.kind peer").toBeTruthy();
});
