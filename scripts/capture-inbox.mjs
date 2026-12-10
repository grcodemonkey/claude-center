/* global process, console, document -- Node script; document is used inside page.evaluate */
// Launches the built app (npm run build first) against a fixture HOME, walks it by keyboard, asserts the
// inbox acceptance, and writes the screenshots.
// Usage: node scripts/capture-inbox.mjs [--out <dir>] [--before] [--keep]
//   --before  only capture the full window as 1-inbox-card-before.png, no asserts
//   --keep    leave the temp HOME in place (open it by hand with HOME=<path> npx electron .)
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { _electron } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt } = parseArgs({
  options: { out: { type: "string", default: join(root, "out", "capture") }, before: { type: "boolean" }, keep: { type: "boolean" } },
});
mkdirSync(opt.out, { recursive: true });
const shot = (name) => join(opt.out, `${name}.png`);

// --- Fixture HOME: 3 Gate stops + 2 working Sessions (same rules as src/main/session-reader.ts) ---
const home = mkdtempSync(join(tmpdir(), "cc-inbox-"));
const now = Date.now();
const min = (m) => now - m * 60_000;
const put = (p, body) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
};
const fixture = (f) => readFileSync(join(root, "test", "fixtures", "inbox", f));
const sessions = [
  { name: "Project Alpha", status: "idle", since: min(12), plan: "alpha.md" },
  { name: "Project Beta", status: "idle", since: min(5), plan: "beta.md" },
  { name: "Project Gamma", status: "idle", since: min(3), plan: "gamma.md" },
  { name: "Project Delta", status: "busy", since: min(20) },
  { name: "Project Epsilon", status: "idle", since: min(40) },
];
sessions.forEach((s, i) => {
  const cwd = `/work/${s.name.toLowerCase().replace(/\W/g, "")}`;
  const sessionId = `fixture-${i}`;
  // pid = this script, so the reader's liveness check passes
  put(
    join(home, ".claude", "sessions", `${i}.json`),
    JSON.stringify({ pid: process.pid, sessionId, cwd, name: s.name, kind: "interactive", status: s.status, statusUpdatedAt: s.since }),
  );
  if (s.plan) put(join(home, ".claude", "plans", `gate-${cwd.slice(1).replace(/\//g, "-")}.md`), fixture(s.plan));
  // One typed human turn that is not an approval, older than the plan file.
  const turn = { type: "user", origin: { kind: "human" }, timestamp: new Date(min(60)).toISOString(), message: { content: "plan this please" } };
  put(join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`), JSON.stringify(turn) + "\n");
});
console.log(`fixture HOME: ${home}`);

// --- Launch the built app ---
const env = { ...process.env, HOME: home };
delete env.ELECTRON_RENDERER_URL; // load the built renderer, not a dev server
const app = await _electron.launch({ executablePath: createRequire(import.meta.url)("electron"), args: [root], env });
try {
  const page = await app.firstWindow();
  await page.waitForLoadState("load");

  if (opt.before) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: shot("1-inbox-card-before") });
  } else {
    const text = (sel) => page.locator(sel).innerText();
    const focused = () => page.evaluate(() => ({ id: document.activeElement?.id, text: document.activeElement?.textContent ?? "" }));

    // Sidebar and card match the fixture.
    await page.getByText("Project Alpha · Sign in by email link").waitFor();
    const side = await text("nav");
    for (const t of ["WAITING FOR YOU · 3", "WORKING · 2", "Plan gate · 12 min", "Project Delta", "working · 20 min", "Project Epsilon", "idle · 40 min"])
      assert.ok(side.includes(t), `sidebar shows "${t}"`);
    assert.ok(side.indexOf("Project Alpha") < side.indexOf("Project Beta") && side.indexOf("Project Beta") < side.indexOf("Project Gamma"), "oldest stop first");
    assert.equal(await page.locator("nav li button").count(), 3, "only waiting rows are buttons");
    const card = await text("main");
    for (const t of ["Plan gate · waiting 12 min", "RISKS · 2", "OPEN QUESTIONS · 2", "Recommended: 15 minutes", "Accepted", "RECOMMENDATIONS · 2"])
      assert.ok(card.includes(t), `card shows "${t}"`);
    await page.screenshot({ path: shot("1-inbox-card-after") });

    // Tab only: a sidebar row first, then Open full plan.
    await page.keyboard.press("Tab");
    assert.ok((await focused()).text.includes("Project Alpha"), "first Tab reaches a sidebar row");
    for (let i = 0; i < 10 && (await focused()).id !== "open-plan"; i++) await page.keyboard.press("Tab");
    assert.equal((await focused()).id, "open-plan", "Tab reaches Open full plan");
    await page.screenshot({ path: shot("4-keyboard-focus-after") });

    // Enter opens the plan; Back to card has focus; Enter goes back; Esc closes the plan too.
    await page.keyboard.press("Enter");
    await page.locator(".markdown table").waitFor();
    assert.equal((await focused()).id, "back-to-card", "Back to card has focus");
    await page.screenshot({ path: shot("2-plan-view-table-after") });
    await page.keyboard.press("Enter");
    await page.locator("#open-plan").waitFor();
    assert.equal((await focused()).id, "open-plan", "focus returns to Open full plan");
    await page.keyboard.press("Enter");
    await page.locator("#back-to-card").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#open-plan").waitFor();

    // A plan link goes to the browser (stubbed here), never into this window.
    await app.evaluate(({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (url) => void globalThis.opened.push(url);
    });
    await page.keyboard.press("Enter");
    const url = page.url();
    await page.getByRole("link", { name: "OWASP session guide" }).click();
    await page.waitForTimeout(500);
    assert.equal(page.url(), url, "a plan link does not navigate the window");
    assert.deepEqual(await app.evaluate(() => globalThis.opened), [
      "https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html",
    ]);

    // With the plan view open, Enter on another sidebar row (Shift+Tab back to it) shows that Session's card.
    for (let i = 0; i < 10 && !(await focused()).text.includes("Project Beta"); i++) await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.getByText("Plan has no fixed sections").waitFor();
    assert.equal(await page.locator(".plan-view").count(), 0, "a new selection shows its card, not the plan view");
    assert.ok((await text("main")).includes("Open full plan"));
    await page.locator("main").screenshot({ path: shot("3-no-fixed-sections-after") });

    await page.getByRole("button", { name: /Project Gamma/ }).click();
    await page.getByText("No recommended answer").waitFor();

    const badge = await app.evaluate(({ app }) => app.getBadgeCount());
    writeFileSync(join(opt.out, "badge-count.txt"), `app.getBadgeCount() = ${badge}\n`);
    assert.equal(badge, 3, "Dock badge = number of Gate stops");
    console.log("all inbox checks passed");
  }
  console.log(`screenshots in ${opt.out}`);
} finally {
  await app.close();
  if (!opt.keep) rmSync(home, { recursive: true, force: true });
}
