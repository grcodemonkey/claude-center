/* global process, console, document, window, Buffer, DataTransfer, File, ClipboardEvent -- Node script; the browser globals are used inside page.evaluate */
// Launches the built app (npm run build first) against a fixture HOME, walks it by keyboard, asserts the
// inbox acceptance, and writes the screenshots.
// Usage: node scripts/capture-inbox.mjs [--out <dir>] [--before] [--keep]
//   --before  only capture the full window as 1-inbox-card-before.png, no asserts
//   --keep    leave the temp HOME in place (open it by hand with HOME=<path> npx electron .)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { crc32, deflateSync } from "node:zlib";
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

// A generated w×h PNG of one color (8-bit RGB), for the paste checks.
function png(w, h, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const row = Buffer.from([0, ...Array.from({ length: w }, () => rgb).flat()]); // filter byte 0, then pixels
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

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
// Theta (three Plan cards from a Work list) has its own socket too.
const thetaSock = join(home, "t.sock");
const thetaLines = [];
const thetaServer = createServer((c) => {
  let data = "";
  c.on("data", (d) => (data += d));
  c.on("end", () => thetaLines.push(...data.split("\n").filter(Boolean)));
});
await new Promise((r) => thetaServer.listen(thetaSock, r));
// Iota (a Turn end with a two-line Decisions block) and Kappa (two Plan cards for a multi-select go) too.
const listenOn = async (name) => {
  const sock = join(home, name);
  const lines = [];
  const server = createServer((c) => {
    let data = "";
    c.on("data", (d) => (data += d));
    c.on("end", () => lines.push(...data.split("\n").filter(Boolean)));
  });
  await new Promise((r) => server.listen(sock, r));
  return { sock, lines, server };
};
const iotaIn = await listenOn("i.sock");
const kappaIn = await listenOn("k.sock");
const lambdaIn = await listenOn("l.sock"); // Lambda: two Report cards from a Work list
const IOTA_MESSAGE = "Moved the **cookie store** to Redis.\n\n## Open decisions\n- Remove the file store now? — Options: yes / no — Recommended: yes\n- Keep the old cookie name? — Options: keep / rename — Recommended: keep";
const ZETA_MESSAGE = "Done. I moved the **session store** to Redis.\n\n- Login keeps working after a restart\n- Old cookies are still read\n\n## Open decisions\n- Remove the file store now? — Options: yes / no — Recommended: yes";
const sessions = [
  { name: "Project Alpha", status: "idle", since: min(12), plan: "alpha.md", sock: alphaSock },
  { name: "Project Beta", status: "idle", since: min(5), plan: "beta.md" },
  { name: "Project Gamma", status: "idle", since: min(3), plan: "gamma.md" },
  { name: "Project Delta", status: "busy", since: min(20) },
  { name: "Project Epsilon", status: "idle", since: min(40) }, // a new Session: no assistant message, stays under Working
  { name: "Project Zeta", status: "idle", since: min(8), sock: zetaSock, last: ZETA_MESSAGE },
  { name: "Project Eta", status: "idle", since: min(6), last: "All done. The tests pass." }, // prose with no Decisions block: stays under Working
  { name: "Project Theta", status: "idle", since: min(2), sock: thetaSock }, // no Gate stop; its Work list gives three Plan cards
  { name: "Project Iota", status: "idle", since: min(1), sock: iotaIn.sock, last: IOTA_MESSAGE },
  { name: "Project Kappa", status: "idle", since: min(1), sock: kappaIn.sock, last: "Planning is done. Two tasks wait for your go." }, // prose only; its Work list gives two Plan cards
  { name: "Project Lambda", status: "idle", since: min(1), sock: lambdaIn.sock, last: "Both tasks are built. Two reports wait for you." },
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
  const sessionId = (s.sessionId = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`); // the sender refuses non-UUIDs
  s.file = join(home, ".claude", "sessions", `${i}.json`);
  put(s.file, JSON.stringify(registry(s)));
  s.planPath = join(home, ".claude", "plans", `gate-${cwd.slice(1).replace(/\//g, "-")}.md`);
  if (s.plan) put(s.planPath, fixture(s.plan));
  // One typed human turn that is not an approval, older than the plan file.
  const turn = { type: "user", origin: { kind: "human" }, timestamp: new Date(min(60)).toISOString(), message: { content: "plan this please" } };
  // A Turn end also has a last assistant message (a tool_use-only record after it is skipped).
  const reply = s.last && [
    { type: "assistant", uuid: `reply-${i}`, isSidechain: false, message: { role: "assistant", content: [{ type: "text", text: s.last }] } },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "sidechain text" }] } },
  ];
  const lines = [turn, ...(reply || [])].map((r) => JSON.stringify(r) + "\n").join("");
  put(join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`), lines);
});
// Invented Work lists: demo-list links to Theta by its `Session:` line; orphan-list links to a Session that is not live.
const planMd = (id, name) =>
  `# ${id} — ${name}\n\n[${name}](https://tasks.example.com/t/${id})\n\n## Approach\nMake the change in one small commit.\n\n## Changes\n- one file\n\n## Evidence\nNo UI.\n\n## Route\ncode — small fix.\n\n## Build model\nsonnet — simple.\n\n## Size\nfits — one slice.\n\n## Risks\n- A snapshot test may need an update.\n\n## Open questions\n- Keep the old name too? → Recommended: no\n`;
const workList = (name, sessionId, tasks) => {
  const dir = join(home, ".claude", "plans", "work-list", name);
  const rows = tasks.map(([id, task]) => `| feat/${id.toLowerCase()} | planned | ${id} | | ${task} | ${id}-plan.md | sonnet |`).join("\n");
  put(join(dir, "state.md"), `# work-list state — list ${name}\nSession: ${sessionId}\n\n| Branch | Phase | ID | Note | Task | Plan | Model |\n|---|---|---|---|---|---|---|\n${rows}\n`);
  for (const [id, task] of tasks) put(join(dir, `${id}-plan.md`), planMd(id, task));
};
workList("demo-list", sessions[7].sessionId, [["DEMO-101", "Add receipt footer"], ["DEMO-102", "Trim image sizes"], ["DEMO-103", "Rename export column"]]);
workList("multi-list", sessions[9].sessionId, [["DEMO-301", "Add gift wrap option"], ["DEMO-302", "Fix footer spacing"]]);
// Report cards: `reported` rows with a `<ID>-report.md`; the evidence paths are listed as text.
const reportMd = (id, name) =>
  `# ${id} — ${name}\n\n- **Task:** [${name}](https://tasks.example.com/t/${id})\n- **PR:** [#${id.slice(-1)}](https://git.example.com/acme/shop/pull/${id.slice(-1)})\n- **Merge state:** open, checks passing\n\n## Evidence\n- /tmp/demo-shots/${id}-before.png\n- /tmp/demo-shots/${id}-after.png\n\n## Draft comment\n**What changed**\n\n- Customers see the new option in the cart.\n\n## Time entry\n1 hour — Added the option to the cart\n`;
{
  const dir = join(home, ".claude", "plans", "work-list", "report-list");
  const tasks = [["DEMO-401", "Add gift note"], ["DEMO-402", "Show stock level"]];
  const rows = tasks.map(([id, task]) => `| feat/${id.toLowerCase()} | reported | ${id} | | ${task} | ${id}-plan.md | sonnet |`).join("\n");
  put(join(dir, "state.md"), `# work-list state — list report-list\nSession: ${sessions[10].sessionId}\n\n| Branch | Phase | ID | Note | Task | Plan | Model |\n|---|---|---|---|---|---|---|\n${rows}\n`);
  for (const [id, task] of tasks) put(join(dir, `${id}-report.md`), reportMd(id, task));
}
workList("orphan-list", "ffffffff-ffff-4fff-8fff-ffffffffffff", [["DEMO-201", "Archive old exports"]]);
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
    // A paste event on the focused element, as a Cmd+V of image files makes it.
    const paste = (files) =>
      page.evaluate((files) => {
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
        document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, files.map((f) => ({ ...f, bytes: [...f.bytes] })));
    // Focus lands a moment after a box opens, so poll for it instead of checking at once.
    const waitFocus = (id, why) =>
      page.waitForFunction((id) => document.activeElement?.id === id, id, { timeout: 5000 }).catch(() => assert.fail(`${why}: focus is not on #${id}`));
    const focused = () => page.evaluate(() => ({ id: document.activeElement?.id, text: document.activeElement?.textContent ?? "" }));

    // Sidebar and card match the fixture.
    await page.getByText("Project Alpha · Sign in by email link").waitFor();
    const side = await text("nav");
    for (const t of ["WAITING FOR YOU · 12", "WORKING · 3", "Project Alpha · waiting 12 min", "Project Zeta · waiting 8 min", "Plan gate", "Your turn", "No live Session", "DEMO-201 — Archive old exports", "Project Delta", "working · 20 min", "Project Epsilon", "idle · 40 min"])
      assert.ok(side.includes(t), `deck shows "${t}"`);
    const at = (n) => side.indexOf(`Project ${n}`);
    assert.ok(at("Alpha") < at("Zeta") && at("Zeta") < at("Beta") && at("Beta") < at("Gamma") && at("Gamma") < at("Theta"), "oldest group first, Gate stops and Turn ends together");
    assert.ok(at("Epsilon") > side.indexOf("WORKING"), "a new Session with no assistant message stays under Working");
    assert.ok(at("Eta") > side.indexOf("WORKING"), "an idle Session with no Decisions block stays under Working");
    assert.equal(await page.locator("nav li button").count(), 13, "only Cards are buttons: 5 + 5 + 2 Report cards live, 1 under No live Session");
    const card = await text("main");
    for (const t of ["Plan gate · waiting 12 min", "RISKS · 2", "OPEN QUESTIONS · 2", "Recommended: 15 minutes", "Accepted", "RECOMMENDATIONS · 2"])
      assert.ok(card.includes(t), `card shows "${t}"`);
    await page.screenshot({ path: shot("1-inbox-card-after") });

    // Tab only: a sidebar row first, then Open full plan.
    await page.keyboard.press("Tab");
    assert.ok((await focused()).text.includes("Project Alpha"), "first Tab reaches a sidebar row");
    for (let i = 0; i < 20 && (await focused()).id !== "open-plan"; i++) await page.keyboard.press("Tab");
    assert.equal((await focused()).id, "open-plan", "Tab reaches Open full plan");
    await page.screenshot({ path: shot("4-keyboard-focus-after") });

    // Enter opens the plan; Back to card has focus; Enter goes back; Esc closes the plan too.
    await page.keyboard.press("Enter");
    await page.locator(".markdown table").waitFor();
    await waitFocus("back-to-card", "Back to card has focus");
    await page.screenshot({ path: shot("2-plan-view-table-after") });
    await page.keyboard.press("Enter");
    await page.locator("#open-plan").waitFor();
    await waitFocus("open-plan", "focus returns to Open full plan");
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
    await page.getByRole("button", { name: /Project Beta/ }).focus();
    await page.keyboard.press("Enter");
    await page.getByText("Plan has no fixed sections").waitFor();
    assert.equal(await page.locator(".plan-view").count(), 0, "a new selection shows its card, not the plan view");
    assert.ok((await text("main")).includes("Open full plan"));
    await page.locator("main").screenshot({ path: shot("3-no-fixed-sections-after") });

    await page.getByRole("button", { name: /Project Gamma/ }).click();
    await page.getByText("No recommended answer").waitFor();

    const badge = await app.evaluate(({ app }) => app.getBadgeCount());
    writeFileSync(join(opt.out, "badge-count.txt"), `app.getBadgeCount() = ${badge}\n`);
    // Badge = 3 Gate stops + 2 Turn ends + 3 Plan cards of Theta + 2 of Kappa + 2 Report cards of Lambda (none held); the Plan card of a Session that is not live is not counted.
    assert.equal(badge, 12, "Dock badge = Cards not yet sent");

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
        images: [],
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
    assert.ok((await text("nav")).includes("WAITING FOR YOU · 12"), "the sent card stays while the Session is idle");
    await page.locator("main").screenshot({ path: shot("6-sent-after") });
    writeFileSync(alpha.file, JSON.stringify(registry({ ...alpha, status: "busy", since: Date.now() })));
    await page.getByText("WAITING FOR YOU · 11").waitFor();
    const nav = await text("nav");
    assert.ok(nav.indexOf("Project Alpha") > nav.indexOf("WORKING"), "Alpha shows under Working");

    // ask-text-box: Beta, Cmd+Shift+A, type, Cmd+Enter. Beta has no Inbox socket.
    await page.getByRole("button", { name: /Project Beta/ }).click();
    await page.getByText("Plan has no fixed sections").waitFor();
    await page.keyboard.press("Meta+Shift+A");
    await page.getByLabel("Your question for the Session").waitFor();
    await waitFocus("decision-text", "the text box has focus");
    await page.keyboard.type("Why store UTC and not the user time zone?");
    await page.locator("main").screenshot({ path: shot("7-ask-text-box-after") });

    // ===== #19: paste images into the text box; main saves them as Attachments =====
    const blue = png(48, 32, [60, 110, 220]);
    const green = png(48, 32, [60, 170, 90]);
    await paste([{ name: "a.png", type: "image/png", bytes: blue }, { name: "b.png", type: "image/png", bytes: green }]);
    await page.locator(".text-box").screenshot({ path: shot("13-paste-chips-after") });
    await paste([{ name: "c.gif", type: "image/gif", bytes: Buffer.from("GIF89a") }]);
    await page.locator(".text-box").screenshot({ path: shot("14-refused-paste-after") });
    assert.equal(await page.locator(".image-chip").count(), 2, "two chips, the GIF is refused");
    assert.ok((await text(".text-box")).includes("Only PNG and JPEG images can be pasted."), "the refusal shows");
    assert.equal(await page.inputValue("#decision-text"), "Why store UTC and not the user time zone?", "a paste of images adds no text");
    await page.getByRole("button", { name: "Remove image 2" }).click();
    assert.equal(await page.locator(".image-chip").count(), 1, "remove drops a chip");
    await page.focus("#decision-text");
    await paste([{ name: "b.png", type: "image/png", bytes: green }]);

    await page.keyboard.press("Meta+Enter");
    await page.getByText("Session not reachable").waitFor();
    const betaRecord = readRecord(beta).record;
    assert.deepEqual({ decision: betaRecord.decision, text: betaRecord.text }, { decision: "ask", text: "Why store UTC and not the user time zone?" });
    const attachmentsDir = join(home, ".claude-center", "attachments");
    assert.equal(betaRecord.images.length, 2, "the record lists two images");
    assert.equal(statSync(attachmentsDir).mode & 0o777, 0o700, "attachments dir is 0700");
    betaRecord.images.forEach((p, i) => {
      assert.ok(p.startsWith(attachmentsDir + "/") && p.endsWith(".png"), `image ${i + 1} is in the attachments dir`);
      assert.equal(statSync(p).mode & 0o777, 0o600, `image ${i + 1} is 0600`);
      assert.deepEqual(readFileSync(p), [blue, green][i], `image ${i + 1} has the pasted bytes`);
    });
    writeFileSync(join(opt.out, "ask-record-with-images.json"), JSON.stringify(betaRecord, null, 2) + "\n");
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
    for (const t of ["waiting 8 min", "Remove the file store now?", "Recommended", "Override", "0 of 1 answered"])
      assert.ok(turnCard.includes(t), `turn card shows "${t}"`);
    assert.ok(!turnCard.includes("sidechain text"), "a sidechain message is not shown");
    assert.ok(!turnCard.includes("Done. I moved"), "the Block card shows the lines, not the prose");
    await page.locator(".app").screenshot({ path: shot("11-your-turn-selected-after") });

    // ===== #37 part B: L shows the Context tail as markdown; Esc closes it =====
    await page.keyboard.press("l");
    await page.locator(".plan-view").waitFor();
    await waitFocus("back-to-card", "the Context tail pane has focus");
    assert.equal(await page.locator("main strong", { hasText: "session store" }).count(), 1, "the tail renders as markdown");
    assert.ok(!(await text("main")).includes("sidechain text"), "a sidechain message is not in the tail");
    await page.screenshot({ path: shot("19-context-tail-after") });
    await page.keyboard.press("Escape");
    await page.locator("#ask").waitFor();

    // A Gate stop must use a Decision, never an Ask.
    assert.deepEqual(await page.evaluate((id) => window.api.ask({ sessionId: id, text: "hi" }), beta.sessionId), { status: "not-waiting" });

    // Cmd+Shift+A opens the box, Cmd+Enter sends one line with the text inline, and no record is written.
    await page.keyboard.press("Meta+Shift+A");
    await page.getByLabel("Your message for the Session").waitFor();
    await waitFocus("ask-text", "the Ask box has focus");
    await page.keyboard.type("Yes, remove it in the same release.");
    await paste([{ name: "z.png", type: "image/png", bytes: blue }]);
    assert.equal(await page.locator(".image-chip").count(), 1, "the Turn end Ask box takes a paste too");
    await page.keyboard.press("Meta+Enter");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    for (let i = 0; i < 20 && zetaLines.length === 0; i++) await page.waitForTimeout(100);
    assert.equal(zetaLines.length, 1, "one Wake line for the Ask");
    // copy of turnWakeMessage(...) in src/main/decision-sender.ts; the image path goes only in the Wake text
    const zetaImage = readdirSync(attachmentsDir).filter((n) => n.startsWith(`${zeta.sessionId}-`));
    assert.equal(zetaImage.length, 1, "one Attachment for the Ask");
    const zetaPath = join(attachmentsDir, zetaImage[0]);
    assert.deepEqual(readFileSync(zetaPath), blue);
    assert.deepEqual(JSON.parse(zetaLines[0]), {
      type: "user",
      message: {
        role: "user",
        content: `Claude Center: a message from Jeremy: Yes, remove it in the same release.\n\nIt has 1 image from Jeremy: ${zetaPath}. Read each one.`,
      },
    });
    assert.equal(records(zeta).length, 0, "an Ask writes no Decision record");
    assert.ok(await page.locator("#ask").isDisabled(), "the card locks after Sent");
    writeFileSync(join(opt.out, "ask-wake-line.txt"), zetaLines[0] + "\n");
    await page.locator(".card").screenshot({ path: shot("12-your-turn-sent-after") });

    // ===== #37 part B: Block card, one line by ⏎ and one by ⌘2 =====
    const iota = sessions[8];
    await page.getByRole("button", { name: /Project Iota/ }).click();
    await page.getByText("Project Iota · Your turn").waitFor();
    assert.equal(await page.locator(".block-lines > li").count(), 2, "one row for each Open decision");
    assert.ok((await text("main")).includes("0 of 2 answered"));
    await page.screenshot({ path: shot("20-block-card-after") });
    await page.keyboard.press("Enter"); // accepts the recommended answer of line 1
    await page.getByText("1 of 2 answered").waitFor();
    assert.ok((await text(".block-lines")).includes("Answer: yes"), "⏎ took the recommended answer");
    assert.equal(iotaIn.lines.length, 0, "the Card does not send before the last line");
    await page.keyboard.press("Meta+2"); // option 2 of line 2
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    for (let i = 0; i < 20 && iotaIn.lines.length === 0; i++) await page.waitForTimeout(100);
    assert.equal(iotaIn.lines.length, 1, "one Wake line for the Block card");
    assert.equal(records(iota).length, 0, "a Block card writes no Gate record");
    const blockRecs = readdirSync(decisionsDir).filter((n) => n.startsWith(`block-${iota.sessionId}-`) && n.endsWith(".json"));
    assert.equal(blockRecs.length, 1, "a Block card writes one block Decision record");
    const blockRec = JSON.parse(readFileSync(join(decisionsDir, blockRecs[0]), "utf8"));
    assert.deepEqual(blockRec.lines, [{ question: "Remove the file store now?", answer: "yes" }, { question: "Keep the old cookie name?", answer: "rename" }]);
    // copy of blockWakeMessage(...) in src/main/decision-sender.ts
    assert.deepEqual(JSON.parse(iotaIn.lines[0]), {
      type: "user",
      message: {
        role: "user",
        content: `Claude Center: Jeremy answered your open decisions.\n1. Remove the file store now? → yes\n2. Keep the old cookie name? → rename\nDecision record: ${join(decisionsDir, blockRecs[0])}`,
      },
    });
    assert.ok(await page.locator("#ask").isDisabled(), "the Block card locks after Sent");
    writeFileSync(join(opt.out, "block-wake-line.txt"), iotaIn.lines[0] + "\n");
    await page.locator(".card").screenshot({ path: shot("21-block-card-sent-after") });

    // ===== #37 part B: multi-select go of two Plan cards =====
    const kappaWake = () => kappaIn.lines;
    await page.getByRole("button", { name: /DEMO-301/ }).click();
    await page.getByRole("heading", { name: "DEMO-301 — Add gift wrap option" }).waitFor();
    await page.keyboard.press("Space");
    await page.locator("nav .row.picked").first().waitFor();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("heading", { name: "DEMO-302 — Fix footer spacing" }).waitFor();
    await page.keyboard.press("Space");
    assert.equal(await page.locator("nav .row.picked").count(), 2, "Space marks both Cards in the deck");
    assert.equal(await page.locator("nav .row.picked .pick").count(), 2, "each mark is readable");
    assert.equal(await page.locator("#go").innerText().then((t) => t.startsWith("Go 2 selected")), true, "Go names the selection");
    await page.keyboard.press("Space"); // a second Space takes the Card out again
    assert.equal(await page.locator("nav .row.picked").count(), 1);
    await page.keyboard.press("Escape"); // Esc clears the selection
    await page.waitForFunction(() => document.querySelectorAll("nav .row.picked").length === 0);
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.getByRole("heading", { name: "DEMO-301 — Add gift wrap option" }).waitFor();
    await page.keyboard.press("Space");
    assert.equal(await page.locator("nav .row.picked").count(), 2);
    // L on a Plan card shows its Session's tail; Esc closes only the pane, the selection stays.
    await page.keyboard.press("l");
    await waitFocus("back-to-card", "the Context tail pane has focus on a Plan card");
    assert.ok((await text("main")).includes("Planning is done. Two tasks wait for your go."));
    await page.keyboard.press("Escape");
    await page.locator("#go").waitFor();
    assert.equal(await page.locator("nav .row.picked").count(), 2, "Esc in the pane keeps the selection");
    await page.screenshot({ path: shot("22-multi-select-after") });
    assert.equal(kappaWake().length, 0, "nothing sent yet");
    await page.keyboard.press("g");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    for (let i = 0; i < 30 && kappaWake().length === 0; i++) await page.waitForTimeout(100);
    await page.waitForTimeout(300);
    assert.equal(kappaWake().length, 1, "one Wake line for the multi-select go");
    const multiWake = JSON.parse(kappaWake()[0]).message.content;
    assert.match(multiWake, /^go DEMO-301, DEMO-302 — Claude Center: Decision records .+wl-multi-list-DEMO-301-\d+\.json, .+wl-multi-list-DEMO-302-\d+\.json\.\n1\. DEMO-301: Keep the old name too\? → no\n2\. DEMO-302: Keep the old name too\? → no$/);
    assert.equal(readdirSync(decisionsDir).filter((n) => n.startsWith("wl-multi-list-")).length, 2, "one record for each Card");
    assert.equal(await page.locator("nav .row.picked").count(), 0, "the selection clears after the go");
    writeFileSync(join(opt.out, "multi-go-wake-line.txt"), kappaWake()[0] + "\n");
    await page.screenshot({ path: shot("23-multi-select-sent-after") });

    // ===== #37 part A: Plan cards, keyboard only =====
    const decisionFiles = () => readdirSync(decisionsDir).filter((n) => n.startsWith("wl-demo-list-"));
    const waitLines = async (n) => {
      for (let i = 0; i < 30 && thetaLines.length < n; i++) await page.waitForTimeout(100);
      assert.equal(thetaLines.length, n, `${n} Wake line(s) on Theta's socket`);
    };
    const wakeOf = (i) => JSON.parse(thetaLines[i]).message.content;
    await page.getByRole("button", { name: /DEMO-101/ }).click();
    await page.getByRole("heading", { name: "DEMO-101 — Add receipt footer" }).waitFor();
    const planCard = await text("main");
    for (const t of ["Task link", "APPROACH", "Make the change in one small commit.", "Route", "code — small fix.", "Build model", "Size", "RISKS", "OPEN QUESTIONS · 1", "Recommended: no", "Accepted", "Open full plan"])
      assert.ok(planCard.includes(t), `Plan card shows "${t}"`);
    await page.screenshot({ path: shot("15-card-deck-after") });
    await page.locator("main").screenshot({ path: shot("16-plan-card-after") });

    // Open full plan: the text comes from main by Card id; Esc goes back.
    await page.click("#open-plan");
    await page.locator(".plan-view").waitFor();
    assert.ok((await text(".plan-view")).includes("# DEMO-101") || (await text(".plan-view")).includes("DEMO-101 — Add receipt footer"), "the full plan shows");
    await page.keyboard.press("Escape");
    await page.locator("#go").waitFor();

    // Keys never fire in a text box: R opens Revise, "g o x" is typed, nothing is sent; Esc closes the box.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.getByRole("heading", { name: "DEMO-103 — Rename export column" }).waitFor();
    await page.keyboard.press("r");
    await waitFocus("revise-text", "the Revise box has focus");
    await page.keyboard.type("g o x");
    assert.equal(await page.inputValue("#revise-text"), "g o x", "letters go to the box, not to the keys");
    await page.keyboard.press("Escape");
    await page.locator("#revise-text").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    assert.equal(thetaLines.length, 0, "no key fired from the text box");

    // G on the first Card, O on the second, X on the third.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.getByRole("heading", { name: "DEMO-101 — Add receipt footer" }).waitFor();
    await page.keyboard.press("g");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    await waitLines(1);
    await page.keyboard.press("ArrowDown");
    await page.getByRole("heading", { name: "DEMO-102 — Trim image sizes" }).waitFor();
    await page.keyboard.press("o");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    await waitLines(2);
    await page.keyboard.press("ArrowDown");
    await page.getByRole("heading", { name: "DEMO-103 — Rename export column" }).waitFor();
    await page.keyboard.press("x");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    await waitLines(3);
    assert.match(wakeOf(0), /^go DEMO-101 — Claude Center: Decision record .+wl-demo-list-DEMO-101-\d+\.json\.\n1\. Keep the old name too\? → no$/);
    assert.match(wakeOf(1), /^go DEMO-102 opus — Claude Center: Decision record /);
    assert.match(wakeOf(2), /^skip DEMO-103 — Claude Center: Decision record /);
    assert.equal(decisionFiles().length, 3, "one Decision record for each Plan card");
    assert.ok((await text("nav")).split("Sent").length - 1 >= 3, "a sent Card stays marked in the deck");
    assert.ok(await page.locator("#go").isDisabled(), "a sent Card is locked");
    writeFileSync(join(opt.out, "plan-wake-lines.txt"), thetaLines.join("\n") + "\n");
    await page.screenshot({ path: shot("17-plan-cards-sent-after") });

    // A Card under No live Session: Copy reply and Open Warp only.
    await page.getByRole("button", { name: /DEMO-201/ }).click();
    await page.getByRole("heading", { name: "DEMO-201 — Archive old exports" }).waitFor();
    assert.equal(await page.locator("#go").count(), 0, "no Go on a Card with no live Session");
    const clip2 = await app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText("Copied").waitFor();
      assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "go DEMO-201");
      await page.getByRole("button", { name: "Copy reply and open Warp" }).click();
      await page.waitForTimeout(300);
      assert.equal((await app.evaluate(() => globalThis.openedPaths)).at(-1), "/Applications/Warp.app");
    } finally {
      await app.evaluate(({ clipboard }, saved) => clipboard.writeText(saved), clip2);
    }
    await page.screenshot({ path: shot("18-no-live-session-after") });

    // ===== #38: Report cards, keyboard only =====
    const lambdaWake = async (n) => {
      for (let i = 0; i < 30 && lambdaIn.lines.length < n; i++) await page.waitForTimeout(100);
      assert.equal(lambdaIn.lines.length, n, `${n} Wake line(s) on Lambda's socket`);
      return JSON.parse(lambdaIn.lines[n - 1]).message.content;
    };
    await page.getByRole("button", { name: /DEMO-401/ }).click();
    await page.getByRole("heading", { name: "DEMO-401 — Add gift note" }).waitFor();
    const reportCard = await text("main");
    for (const t of ["Report card · report-list", "Task link", "PR link", "Merge state", "open, checks passing", "EVIDENCE · 2", "/tmp/demo-shots/DEMO-401-before.png", "TIME ENTRY", "1 hour — Added the option to the cart", "Customers see the new option in the cart.", "Post", "Post with edits", "Fix PR"])
      assert.ok(reportCard.includes(t), `Report card shows "${t}"`);
    await page.locator("main").screenshot({ path: shot("24-report-card-after") });
    await page.keyboard.press("p");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    assert.match(await lambdaWake(1), /^post DEMO-401 — Claude Center: Decision record .+wl-report-list-DEMO-401-\d+\.json\.$/);
    const rec = JSON.parse(readFileSync(join(decisionsDir, readdirSync(decisionsDir).find((n) => n.startsWith("wl-report-list-DEMO-401-"))), "utf8"));
    assert.equal(rec.decision, "post");
    assert.equal(rec.text, null);
    assert.ok(await page.locator("#post").isDisabled(), "a sent Report card is locked");

    // E: the box takes letters (no key fires), ⌘↩ sends the edits.
    await page.getByRole("button", { name: /DEMO-402/ }).click();
    await page.getByRole("heading", { name: "DEMO-402 — Show stock level" }).waitFor();
    await page.keyboard.press("e");
    await waitFocus("report-text", "the edits box has focus");
    await page.keyboard.type("p f e Shorter please.");
    assert.equal(await page.inputValue("#report-text"), "p f e Shorter please.", "letters go to the box, not to the keys");
    assert.equal(lambdaIn.lines.length, 1, "no key fired from the text box");
    await page.screenshot({ path: shot("25-report-edits-before-send") });
    await page.keyboard.press("Meta+Enter");
    await page.locator(".card .status", { hasText: "Sent" }).waitFor();
    assert.match(await lambdaWake(2), /^post DEMO-402: p f e Shorter please\. — Claude Center: Decision record .+wl-report-list-DEMO-402-\d+\.json\.$/);
    writeFileSync(join(opt.out, "report-wake-lines.txt"), lambdaIn.lines.join("\n") + "\n");
    await page.screenshot({ path: shot("26-report-cards-sent-after") });
    console.log("all inbox checks passed");
  }
  console.log(`screenshots in ${opt.out}`);
} finally {
  await app.close();
  sockServer.close();
  zetaServer.close();
  thetaServer.close();
  iotaIn.server.close();
  kappaIn.server.close();
  lambdaIn.server.close();
  if (!opt.keep) rmSync(home, { recursive: true, force: true });
}
