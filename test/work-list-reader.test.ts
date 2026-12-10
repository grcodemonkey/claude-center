import { readFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listNoLiveSessionCards, listSessions } from "../src/main/session-reader";
import { listWorkLists, noLiveSessionCards, parseWorkListState, planCardsFor } from "../src/main/work-list-reader";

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
