import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatePlanPath } from "../src/main/session-reader";

const gate = join(homedir(), ".claude", "hooks", "plan-gate.mjs");

// Runs the real gate with no plan and one human turn; the deny reason names the plan path.
function gatePath(cwd: string): { home: string; path: string } {
  const home = mkdtempSync(join(tmpdir(), "gp-"));
  const transcript = join(home, "t.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "user", origin: { kind: "human" }, timestamp: "2000-01-01T00:00:00Z", message: { content: "hi" } }) + "\n");
  mkdirSync(join(home, ".claude", "plans"), { recursive: true });
  const input = JSON.stringify({ session_id: "s", cwd, transcript_path: transcript, permission_mode: "auto", tool_input: { file_path: join(cwd, "x.ts") } });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.PLAN_GATE;
  const out = spawnSync(process.execPath, [gate], { input, env, encoding: "utf8" }).stdout;
  const reason = JSON.parse(out).hookSpecificOutput.permissionDecisionReason as string;
  return { home, path: reason.match(/Write the plan to (\S+) /)![1] };
}

describe.skipIf(!existsSync(gate))("gatePlanPath parity with plan-gate.mjs", () => {
  it.each(["/work/proj", "/work/proj/.claude/worktrees/x"])("%s", (cwd) => {
    const { home, path } = gatePath(cwd);
    expect(gatePlanPath(cwd, home)).toBe(path);
  });
});
