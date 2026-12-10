/* global process, console, document, window -- Node script; document is used inside page.evaluate */
// Launches the built app (npm run build first) against a fixture HOME, walks it by keyboard, asserts the
// inbox acceptance, and writes the screenshots.
// Usage: node scripts/capture-inbox.mjs [--out <dir>] [--before] [--keep]
//   --before  only capture the full window as 1-inbox-card-before.png, no asserts
//   --keep    leave the temp HOME in place (open it by hand with HOME=<path> npx electron .)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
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

// --- Fixture HOME: 3 Gate stops + 1 Turn end + 2 working Sessions (same rules as src/main/session-reader.ts) ---
const home = mkdtempSync(join(tmpdir(), "cc-inbox-"));
const now = Date.now();
const min = (m) => now - m * 60_000;
const put = (p, body) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
};
const fixture = (f) => readFileSync(join(root, "test", "fixtures", "inbox", f));
// Only Alpha has an Inbox socket; Beta and Gamma show the "not reachable" path.
const alphaSock = join(home, "a.sock");
const wakeLines = [];
const sockServer = createServer((c) => {
  let data = "";
  c.on("data", (d) => (data += d));
  c.on("end", () => wakeLines.push(...data.split("\n").filter(Boolean)));
});
await new Promise((r) => sockServer.listen(alphaSock, r));
// Zeta (the Turn end) has its own socket, so its Ask line is told apart from Alpha's go.
const zetaSock = join(home, "z.sock");
const zetaLines = [];
const zetaServer = createServer((c) => {
  let data = "";
  c.on("data", (d) => (data += d));
  c.on("end", () => zetaLines.push(...data.split("\n").filter(Boolean)));
});
await new Promise((r) => zetaServer.listen(zetaSock, r));
const ZETA_MESSAGE = "Done. I moved the **session store** to Redis.\n\n- Login keeps working after a restart\n- Old cookies are still read\n\nShould I remove the file store now?";
const sessions = [
  { name: "Project Alpha", status: "idle", since: min(12), plan: "alpha.md", sock: alphaSock },
  { name: "Project Beta", status: "idle", since: min(5), plan: "beta.md" },
  { name: "Project Gamma", status: "idle", since: min(3), plan: "gamma.md" },
  { name: "Project Delta", status: "busy", since: min(20) },
  { name: "Project Epsilon", status: "idle", since: min(40) }, // a new Session: no assistant message, stays under Working
  { name: "Project Zeta", status: "idle", since: min(8), sock: zetaSock, last: ZETA_MESSAGE },
];
const registry = (s) => ({
  pid: process.pid, // this script, so the reader's liveness check passes
  sessionId: s.sessionId,
  cwd: s.cwd,
  name: s.name,
  kind: "interactive",
  status: s.status,
  statusUpdatedAt: s.since,
  ...(s.sock ? { messagingSocketPath: s.sock } : {}),
});
sessions.forEach((s, i) => {
  const cwd = (s.cwd = `/work/${s.name.toLowerCase().replace(/\W/g, "")}`);
  const sessionId = (s.sessionId = `00000000-0000-4000-8000-00000000000${i}`); // the sender refuses non-UUIDs
  s.file = join(home, ".claude", "sessions", `${i}.json`);
  put(s.file, JSON.stringify(registry(s)));
  s.planPath = join(home, ".claude", "plans", `gate-${cwd.slice(1).replace(/\//g, "-")}.md`);
  if (s.plan) put(s.planPath, fixture(s.plan));
  // One typed human turn that is not an approval, older than the plan file.
  const turn = { type: "user", origin: { kind: "human" }, timestamp: new Date(min(60)).toISOString(), message: { content: "plan this please" } };
  // A Turn end also has a last assistant message (a tool_use-only record after it is skipped).
  const reply = s.last && [
    { type: "assistant", isSidechain: false, message: { role: "assistant", content: [{ type: "text", text: s.last }] } },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "sidechain text" }] } },
  ];
  const lines = [turn, ...(reply || [])].map((r) => JSON.stringify(r) + "\n").join("");
  put(join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`), lines);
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
    for (const t of ["WAITING FOR YOU · 4", "WORKING · 2", "Plan gate · 12 min", "Your turn · 8 min", "Project Delta", "working · 20 min", "Project Epsilon", "idle · 40 min"])
      assert.ok(side.includes(t), `sidebar shows "${t}"`);
    const at = (n) => side.indexOf(`Project ${n}`);
    assert.ok(at("Alpha") < at("Zeta") && at("Zeta") < at("Beta") && at("Beta") < at("Gamma"), "oldest first, Gate stops and Turn ends together");
    assert.ok(at("Epsilon") > side.indexOf("WORKING"), "a new Session with no assistant message stays under Working");
    assert.equal(await page.locator("nav li button").count(), 4, "only waiting rows are buttons");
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
    assert.equal(badge, 4, "Dock badge = the Waiting for you count");

    // ===== #8: Go, Overrides, Ask, and Modify =====
    const [alpha, beta, gamma, delta] = sessions;
    const decisionsDir = join(home, ".claude-center", "decisions");
    const records = (s) => {
      try {
        return readdirSync(decisionsDir).filter((n) => n.startsWith(`${s.sessionId}-`) && n.endsWith(".json"));
      } catch {
        return [];
      }
    };
    const readRecord = (s) => {
      const names = records(s);
      assert.equal(names.length, 1, `exactly one record for ${s.name}`);
      return { path: join(decisionsDir, names[0]), record: JSON.parse(readFileSync(join(decisionsDir, names[0]), "utf8")) };
    };
    const sha = (buf) => createHash("sha256").update(buf).digest("hex");
    const go = page.locator("#go");

    // keyboard-walk: Tab from Open full plan reaches Override, Override, Go, Ask, Modify in that order.
    await page.getByRole("button", { name: /Project Alpha/ }).click();
    await page.locator("#back-to-card").click(); // Alpha's plan view is still open from the link check above
    await page.locator(".override-button").first().waitFor();
    await page.focus("#open-plan");
    const order = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Tab");
      order.push((await focused()).text.replace(/\s*⌘.*$/, ""));
    }
    assert.deepEqual(order, ["Override", "Override", "Go with recommendations", "Ask a question", "Modify"], "focus order");

    // override-go-label: Override the first question by keyboard.
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+Tab");
    assert.equal((await focused()).text, "Override");
    await page.keyboard.press("Enter");
    await page.keyboard.type("30 minutes");
    await page.getByText("Overridden").waitFor();
    assert.equal(await page.locator(".chip.overridden").count(), 1, "one Overridden chip");
    assert.match(await go.innerText(), /^Go with 1 override/);
    await page.locator("main").screenshot({ path: shot("5-override-go-label-after") });
    await page.screenshot({ path: shot("5-override-go-label-window-after") });

    // go-writes-record + go-sends-wake: Tab out of the field, then Cmd+Enter.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Meta+Enter");
    await page.locator(".status", { hasText: "Sent" }).waitFor();
    const { path: alphaRecordPath, record: goRecord } = readRecord(alpha);
    assert.deepEqual(
      { ...goRecord, at: undefined },
      {
        sessionId: alpha.sessionId,
        planPath: alpha.planPath,
        planSha256: sha(fixture("alpha.md")),
        decision: "go",
        overrides: [{ question: "How long is a link valid?", answer: "30 minutes" }],
        text: null,
        at: undefined,
      },
    );
    writeFileSync(join(opt.out, "go-record.json"), JSON.stringify(goRecord, null, 2) + "\n");
    for (let i = 0; i < 20 && wakeLines.length === 0; i++) await page.waitForTimeout(100);
    assert.equal(wakeLines.length, 1, "one Wake line");
    // copy of wakeMessage("go", ...) in src/main/decision-sender.ts
    const wakeText = `Claude Center: Decision record ${alphaRecordPath} holds Jeremy's go for ${alpha.planPath}. Read it, apply any overrides, and continue the plan.`;
    assert.deepEqual(JSON.parse(wakeLines[0]), { type: "user", message: { role: "user", content: wakeText } });
    writeFileSync(join(opt.out, "wake-line.txt"), wakeLines[0] + "\n");

    // sent-then-leaves: the "Sent" card stays while Alpha is idle, then leaves when Alpha goes busy.
    await page.waitForTimeout(800); // let the watcher see the record
    assert.ok((await text("nav")).includes("WAITING FOR YOU · 4"), "the sent card stays while the Session is idle");
    await page.locator("main").screenshot({ path: shot("6-sent-after") });
    writeFileSync(alpha.file, JSON.stringify(registry({ ...alpha, status: "busy", since: Date.now() })));
    await page.getByText("WAITING FOR YOU · 3").waitFor();
    const nav = await text("nav");
    assert.ok(nav.indexOf("Project Alpha") > nav.indexOf("WORKING"), "Alpha shows under Working");

    // ask-text-box: Beta, Cmd+Shift+A, type, Cmd+Enter. Beta has no Inbox socket.
    await page.getByRole("button", { name: /Project Beta/ }).click();
    await page.getByText("Plan has no fixed sections").waitFor();
    await page.keyboard.press("Meta+Shift+A");
    await page.getByLabel("Your question for the Session").waitFor();
    assert.equal((await focused()).id, "decision-text", "the text box has focus");
    await page.keyboard.type("Why store UTC and not the user time zone?");
    await page.locator("main").screenshot({ path: shot("7-ask-text-box-after") });
    await page.keyboard.press("Meta+Enter");
    await page.getByText("Session not reachable").waitFor();
    assert.deepEqual(
      { decision: readRecord(beta).record.decision, text: readRecord(beta).record.text },
      { decision: "ask", text: "Why store UTC and not the user time zone?" },
    );
    const clip = await app.evaluate(({ clipboard, shell }) => {
      const saved = clipboard.readText(); // put the user's clipboard back after the check
      globalThis.openedPaths = [];
      shell.openPath = async (p) => (globalThis.openedPaths.push(p), "");
      return saved;
    });
    try {
      await page.getByRole("button", { name: "Copy go and open Warp" }).click();
      await page.waitForTimeout(300);
      assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "go");
      assert.deepEqual(await app.evaluate(() => globalThis.openedPaths), ["/Applications/Warp.app"]);
    } finally {
      await app.evaluate(({ clipboard }, saved) => clipboard.writeText(saved), clip);
    }
    await page.locator("main").screenshot({ path: shot("8-unreachable-after") });

    // go-blocked-no-answer: Gamma's question has no recommended answer.
    await page.getByRole("button", { name: /Project Gamma/ }).click();
    await page.getByText("No recommended answer").waitFor();
    assert.ok(await go.isDisabled(), "Go is disabled with no answer");
    await page.locator("main").screenshot({ path: shot("9-go-blocked-after") });
    await page.getByRole("button", { name: "Override" }).click();
    await page.keyboard.type("Terms v2");
    assert.ok(await go.isEnabled(), "an Override enables Go");
    await page.keyboard.press("Escape"); // Esc drops the Override
    assert.ok(await go.isDisabled(), "Esc drops the Override");

    // plan-changed-refused: a stale hash is refused and writes nothing; a rewrite shows the line.
    // Main refuses a go that leaves Gamma's no-recommendation question unanswered, so the request answers it.
    const gammaReq = { sessionId: gamma.sessionId, decision: "go", overrides: [{ question: "Which terms text do we use?", answer: "Terms v2" }], text: null };
    const stale = await page.evaluate((r) => window.api.send({ ...r, planSha256: "0".repeat(64) }), gammaReq);
    assert.deepEqual(stale, { status: "plan-changed" });
    assert.equal(records(gamma).length, 0, "a refusal writes no file");
    appendFileSync(gamma.planPath, "- Show the terms version on the receipt.\n");
    await page.getByText("The plan changed after you read it. Read it again, then decide.").waitFor();
    await page.locator("main").screenshot({ path: shot("10-plan-changed-after") });

    // renderer-paths-ignored: main uses the Session's own planPath. Delta is busy: not-waiting.
    const ignored = await page.evaluate(
      (r) => window.api.send({ ...r, planPath: "/tmp/x.md", socketPath: "/tmp/x.sock" }),
      { ...gammaReq, planSha256: sha(readFileSync(gamma.planPath)) },
    );
    assert.equal(ignored.status, "unreachable");
    assert.equal(readRecord(gamma).record.planPath, gamma.planPath, "the record has the Session's own planPath");
    const notWaiting = await page.evaluate((r) => window.api.send(r), { ...gammaReq, sessionId: delta.sessionId, planSha256: "0".repeat(64) });
    assert.deepEqual(notWaiting, { status: "not-waiting" });

    // ===== #18: a Turn end shows under Waiting for you with its last message and an Ask box =====
    const zeta = sessions[5];
    await page.getByRole("button", { name: /Project Zeta/ }).click();
    await page.getByText("Project Zeta · Your turn").waitFor();
    const zetaNav = await text("nav");
    const working = zetaNav.slice(zetaNav.indexOf("WORKING"));
    assert.ok(working.includes("Project Delta") && working.includes("Project Epsilon") && !working.includes("Project Zeta"), "Working has no Turn end");
    const turnCard = await text("main");
    for (const t of ["waiting 8 min", "Done. I moved the session store to Redis.", "Should I remove the file store now?"])
      assert.ok(turnCard.includes(t), `turn card shows "${t}"`);
    assert.ok(!turnCard.includes("sidechain text"), "a sidechain message is not shown");
    assert.equal(await page.locator("main strong", { hasText: "session store" }).count(), 1, "the message renders as markdown");
    await page.locator(".app").screenshot({ path: shot("11-your-turn-selected-after") });

    // A Gate stop must use a Decision, never an Ask.
    assert.deepEqual(await page.evaluate((id) => window.api.ask({ sessionId: id, text: "hi" }), beta.sessionId), { status: "not-waiting" });

    // Cmd+Shift+A opens the box, Cmd+Enter sends one line with the text inline, and no record is written.
    await page.keyboard.press("Meta+Shift+A");
    await page.getByLabel("Your message for the Session").waitFor();
    assert.equal((await focused()).id, "ask-text", "the Ask box has focus");
    await page.keyboard.type("Yes, remove it in the same release.");
    await page.keyboard.press("Meta+Enter");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    for (let i = 0; i < 20 && zetaLines.length === 0; i++) await page.waitForTimeout(100);
    assert.equal(zetaLines.length, 1, "one Wake line for the Ask");
    // copy of turnWakeMessage(...) in src/main/decision-sender.ts
    assert.deepEqual(JSON.parse(zetaLines[0]), {
      type: "user",
      message: { role: "user", content: "Claude Center: a message from Jeremy: Yes, remove it in the same release." },
    });
    assert.equal(records(zeta).length, 0, "an Ask writes no Decision record");
    assert.ok(await page.locator("#ask").isDisabled(), "the card locks after Sent");
    writeFileSync(join(opt.out, "ask-wake-line.txt"), zetaLines[0] + "\n");
    await page.locator(".card").screenshot({ path: shot("12-your-turn-sent-after") });
    console.log("all inbox checks passed");
  }
  console.log(`screenshots in ${opt.out}`);
} finally {
  await app.close();
  sockServer.close();
  zetaServer.close();
  if (!opt.keep) rmSync(home, { recursive: true, force: true });
}
