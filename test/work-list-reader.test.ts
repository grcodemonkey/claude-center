import { readFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listNoLiveSessionCards, listSessions } from "../src/main/session-reader";
import { listWorkLists, noLiveSessionCards, parseWorkListState, planCardsFor, reportCardsFor } from "../src/main/work-list-reader";

const dir = new URL("./fixtures/work-list", import.meta.url).pathname;
const lists = listWorkLists(dir);
const alpha = lists.find((l) => l.list === "list-alpha")!;
const beta = lists.find((l) => l.list === "list-beta")!;

describe("parseWorkListState", () => {
  it("reads the Session line and the first table by header text, in any column order", () => {
    const s = parseWorkListState(readFileSync(join(dir, "list-alpha/state.md"), "utf8"));
    expect(s.sessionId).toBe("11111111-1111-4111-8111-111111111111");
    expect(s.rows).toHaveLength(6); // the later table is ignored
    expect(s.rows[0]).toMatchObject({ id: "CLIENTS-101", phase: "planned", task: "Cart totals" });
  });
  it("no Session line gives null", () => {
    expect(parseWorkListState("# x\n\n| ID | Phase |\n|---|---|\n| A-1 | planned |\n").sessionId).toBeNull();
  });
});

describe("listWorkLists", () => {
  it("makes a Plan card only for Phase exactly planned with a Plan file, newest rev wins", () => {
    // 102: no file; 103 build(...), 104 done(...), 105 plan-only: not planned
    expect(alpha.planCards.map((c) => c.taskId)).toEqual(["CLIENTS-101", "CLIENTS-106"]);
    const rev = alpha.planCards[1];
    expect(rev.planPath).toMatch(/CLIENTS-106-rev2-plan\.md$/);
    expect(rev.approach).toBe("Revised plan.");
  });
  it("parses the plan template, task URL, and both Open question forms", () => {
    const c = alpha.planCards[0];
    expect(c).toMatchObject({ taskName: "Cart totals", taskUrl: "https://tasks.example.com/t/101", route: "code — small fix.", size: "fits — one slice." });
    expect(c.buildModel).toBe("sonnet — simple.");
    expect(c.openQuestions).toEqual([
      { question: "`rounding`: round per line or per cart?", recommended: "per cart." },
      { question: "Show tax apart?", recommended: "yes" },
      { question: "No answer yet here?", recommended: null },
    ]);
    expect(alpha.planCards[1].openQuestions).toEqual([{ question: "Round half up?", recommended: "yes" }]);
  });
  it("a Work list with no Session line keeps its Cards, with no Session", () => {
    expect(beta.sessionId).toBeNull();
    expect(beta.planCards).toHaveLength(1);
  });
  it("links Cards to a live Session; the rest are No live Session", () => {
    const sid = alpha.sessionId!;
    expect(planCardsFor(lists, sid)).toHaveLength(2);
    expect(noLiveSessionCards(lists, new Set([sid])).map((c) => c.taskId)).toEqual(["CLIENTS-201"]);
    expect(noLiveSessionCards(lists, new Set()).map((c) => c.taskId)).toEqual(["CLIENTS-101", "CLIENTS-106", "CLIENTS-201"]);
  });
  it("a row whose ID cannot name a record file makes no Plan or Report card", () => {
    const d = mkdtempSync(join(tmpdir(), "wl-unsafe-"));
    mkdirSync(join(d, "l"));
    writeFileSync(join(d, "l", "state.md"), "| ID | Phase |\n|---|---|\n| CLIENTS 1 | planned |\n| .hidden | reported |\n");
    writeFileSync(join(d, "l", "CLIENTS 1-plan.md"), "# CLIENTS 1 — t\n");
    writeFileSync(join(d, "l", ".hidden-report.md"), "# r\n");
    const [l] = listWorkLists(d);
    expect([l.planCards, l.reportCards]).toEqual([[], []]);
  });
  it("a plan whose title ID is not its row ID makes no Card (the ID names the record file)", () => {
    const d = mkdtempSync(join(tmpdir(), "wl-title-"));
    mkdirSync(join(d, "l"));
    writeFileSync(join(d, "l", "state.md"), "| ID | Phase |\n|---|---|\n| CLIENTS-1 | planned |\n");
    writeFileSync(join(d, "l", "CLIENTS-1-plan.md"), "# ../../escape — t\n");
    expect(listWorkLists(d)[0].planCards).toEqual([]);
  });
  it("a plan rewrite changes the Card id", () => {
    const home = mkdtempSync(join(tmpdir(), "wl-"));
    const wl = join(home, "l1");
    cpSync(join(dir, "list-beta"), wl, { recursive: true });
    const id = () => listWorkLists(home)[0].planCards[0].id;
    const before = id();
    expect(before).toMatch(/^plan:l1:CLIENTS-201:[0-9a-f]{64}$/);
    writeFileSync(join(wl, "CLIENTS-201-plan.md"), "# CLIENTS-201 — Wishlist\n\n## Approach\nChanged.\n");
    expect(id()).not.toBe(before);
  });
});

describe("listSessions", () => {
  it("puts Plan cards on the live Session view and the rest in No live Session", () => {
    const home = mkdtempSync(join(tmpdir(), "wl-home-"));
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
    cpSync(dir, join(home, ".claude", "plans", "work-list"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "sessions", `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: "11111111-1111-4111-8111-111111111111", cwd: "/tmp/alpha", status: "busy" }),
    );
    const views = listSessions(home);
    expect(views[0].planCards.map((c) => c.taskId)).toEqual(["CLIENTS-101", "CLIENTS-106"]);
    expect(listNoLiveSessionCards(views, home).map((c) => c.taskId)).toEqual(["CLIENTS-201"]);
  });
});

describe("planMarkdownFor", () => {
  it("returns the file text for a known Card id, null for an unknown id or a changed file", async () => {
    const { planMarkdownFor, readWorkList } = await import("../src/main/work-list-reader");
    const tmp = mkdtempSync(join(tmpdir(), "wl-md-"));
    cpSync(join(dir, "list-alpha"), tmp, { recursive: true });
    const c = readWorkList(tmp, "copy")!.planCards[0];
    expect(planMarkdownFor([c], c.id)).toContain("# CLIENTS-101 — Cart totals");
    expect(planMarkdownFor([c], "plan:nope")).toBeNull();
    writeFileSync(c.planPath, "changed");
    expect(planMarkdownFor([c], c.id)).toBeNull();
  });
});

describe("Report cards", () => {
  const REPORT = `# CLIENTS-301 — Gift wrap option report

- **Task:** [Gift wrap](https://tasks.example.com/t/301)
- **PR:** [#12](https://git.example.com/acme/shop/pull/12)
- **Merge state:** merged into \`main\`

## Evidence
- /tmp/shots/cart-before.png
- ![after](/tmp/shots/cart-after.jpg)

## Draft comment
**What changed**
- Customers can add gift wrap.

## Time entry
1 hour — Added gift wrap choice
`;
  const make = (rows: string, files: Record<string, string>) => {
    const home = mkdtempSync(join(tmpdir(), "wl-rep-"));
    mkdirSync(join(home, "l1"));
    writeFileSync(join(home, "l1", "state.md"), `Session: 11111111-1111-4111-8111-111111111111\n\n| ID | Phase | Task |\n|---|---|---|\n${rows}\n`);
    for (const [n, body] of Object.entries(files)) writeFileSync(join(home, "l1", n), body);
    return home;
  };
  it("a reported row with its report file is a Report card; the fields are extracted", () => {
    const home = make("| CLIENTS-301 | reported | Gift wrap |", { "CLIENTS-301-report.md": REPORT });
    const [l] = listWorkLists(home);
    expect(l.reportCards).toHaveLength(1);
    const c = l.reportCards[0];
    expect(c.id).toMatch(/^report:l1:CLIENTS-301:[0-9a-f]{64}$/);
    expect(c).toMatchObject({
      taskId: "CLIENTS-301", title: "CLIENTS-301 — Gift wrap option report", taskUrl: "https://tasks.example.com/t/301",
      prUrl: "https://git.example.com/acme/shop/pull/12", mergeState: "merged into main",
      evidence: ["/tmp/shots/cart-before.png", "/tmp/shots/cart-after.jpg"], timeEntry: "1 hour — Added gift wrap choice",
    });
    expect(c.markdown).toBe(REPORT);
    expect(reportCardsFor([l], "11111111-1111-4111-8111-111111111111")).toHaveLength(1);
    expect(noLiveSessionCards([l], new Set()).map((x) => x.id)).toEqual([c.id]);
  });
  it("another phase, or no report file, makes no Card", () => {
    const home = make("| A-1 | reported(late) | x |\n| A-2 | reported | y |\n| A-3 | done | z |", { "A-1-report.md": "# a", "A-3-report.md": "# c" });
    expect(listWorkLists(home)[0].reportCards).toEqual([]);
  });
  it("a minimal file still makes a Card: row task name for the title, null and empty fields", () => {
    const home = make("| A-1 | reported | Fix the footer |", { "A-1-report.md": "Done. Nothing else to say.\n" });
    expect(listWorkLists(home)[0].reportCards[0]).toMatchObject({
      title: "Fix the footer", taskUrl: null, prUrl: null, mergeState: null, evidence: [], timeEntry: null,
    });
  });
  it("a rewrite is a new Card id; a time entry on the next line is found", () => {
    const home = make("| A-1 | reported | t |", { "A-1-report.md": "Time entry:\n- 30 min — Fixed footer\n" });
    const id = () => listWorkLists(home)[0].reportCards[0].id;
    const before = id();
    expect(listWorkLists(home)[0].reportCards[0].timeEntry).toBe("30 min — Fixed footer");
    writeFileSync(join(home, "l1", "A-1-report.md"), "changed");
    expect(id()).not.toBe(before);
  });
  it("listSessions puts Report cards on the linked Session", () => {
    const home = mkdtempSync(join(tmpdir(), "wl-rep-home-"));
    mkdirSync(join(home, ".claude", "sessions"), { recursive: true });
    const wl = join(home, ".claude", "plans", "work-list", "l1");
    mkdirSync(wl, { recursive: true });
    writeFileSync(join(wl, "state.md"), "Session: 11111111-1111-4111-8111-111111111111\n\n| ID | Phase | Task |\n|---|---|---|\n| A-1 | reported | t |\n");
    writeFileSync(join(wl, "A-1-report.md"), "# A-1 — t\n");
    writeFileSync(
      join(home, ".claude", "sessions", `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: "11111111-1111-4111-8111-111111111111", cwd: "/tmp/alpha", status: "busy" }),
    );
    expect(listSessions(home)[0].reportCards.map((c) => c.taskId)).toEqual(["A-1"]);
    expect(listNoLiveSessionCards(listSessions(home), home)).toEqual([]);
  });
});
