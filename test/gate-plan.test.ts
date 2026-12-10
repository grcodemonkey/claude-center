import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseGatePlan } from "../src/main/gate-plan";

const load = (name: string) => readFileSync(new URL(`./fixtures/plans/${name}`, import.meta.url));
const full = parseGatePlan(load("full.md"));

describe("parseGatePlan", () => {
  it("title-first-h1: uses the first # line as written, else null", () => {
    expect(full.title).toBe("Plan: Example");
    expect(parseGatePlan(Buffer.from("## Context\nx\n")).title).toBeNull();
  });

  it("skip-code-fences: ignores a fenced ## Risks example", () => {
    expect(full.risks.map((r) => r.text)).not.toContain("this fenced risk must not count");
    expect(full.risks).toHaveLength(5);
  });

  it("section-by-heading: matches heading text trimmed and case-insensitive, ends at next heading", () => {
    const p = parseGatePlan(Buffer.from("# T\n\n##  OPEN QUESTIONS  \n- q\n# Next\n- not a question\n"));
    expect(p.openQuestions).toEqual([{ question: "q", recommended: null }]);
  });

  it("summary-context-paragraph: joins the first Context paragraph with one space", () => {
    expect(full.summary).toBe("First line of the context wraps to a second line.");
    expect(parseGatePlan(load("no-fixed-sections.md")).summary).toBe("Old format.");
    expect(parseGatePlan(Buffer.from("# T\n")).summary).toBeNull();
  });

  it("bullet-items: joins indented continuations, ignores None. and other text", () => {
    expect(full.risks[3].text).toBe("an untagged risk that wraps onto a second line");
    expect(full.recommendations).toEqual(["Do the first thing.", "Do the second thing."]);
    expect(parseGatePlan(load("no-recommendation.md")).recommendations).toEqual([]);
  });

  it("risk-level-tag: reads the tag case-insensitively, defaults to medium", () => {
    expect(full.risks.map((r) => r.level)).toEqual(["high", "medium", "low", "medium", "medium"]);
    expect(full.risks[1].text).toBe("a medium risk");
    expect(full.risks[4].text).toBe("[weird] unknown tag stays whole");
  });

  it("question-recommended-split: splits on the first separator only", () => {
    expect(full.openQuestions).toEqual([
      { question: "Which color?", recommended: "blue — it is calm." },
      { question: "Which size?", recommended: null },
    ]);
  });

  it("question-recommended-split: an empty answer gives null and no separator leak", () => {
    const p = parseGatePlan(Buffer.from("# T\n\n## Open questions\n- Q — Recommended:\n"));
    expect(p.openQuestions).toEqual([{ question: "Q", recommended: null }]);
  });

  it("missing-section-empty: missing sections give [], flag only when none exist", () => {
    const old = parseGatePlan(load("no-fixed-sections.md"));
    expect(old).toMatchObject({ risks: [], openQuestions: [], recommendations: [], hasFixedSections: false });
    const partial = parseGatePlan(load("no-recommendation.md"));
    expect(partial.risks).toEqual([]);
    expect(partial.hasFixedSections).toBe(true);
  });

  it("sha256-raw-bytes: hashes the input bytes, CRLF included", () => {
    const bytes = load("full.md");
    expect(full.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    const crlf = Buffer.from(bytes.toString().replace(/\n/g, "\r\n"));
    expect(parseGatePlan(crlf).sha256).toBe(createHash("sha256").update(crlf).digest("hex"));
    expect(parseGatePlan(crlf).sha256).not.toBe(full.sha256);
  });

  it("crlf-tolerant: parses CRLF input the same as LF", () => {
    const crlf = parseGatePlan(Buffer.from(load("full.md").toString().replace(/\n/g, "\r\n")));
    expect({ ...crlf, sha256: "" }).toEqual({ ...full, sha256: "" });
  });

  it("arrow-recommended: accepts ' → Recommended: ' with an optional 'Q: ' prefix", () => {
    const p = parseGatePlan(Buffer.from("# T\n\n## Open questions\n- Q: Ship now? → Recommended: yes\n- Plain → Recommended: no\n- Old form — Recommended: maybe\n"));
    expect(p.openQuestions).toEqual([
      { question: "Ship now?", recommended: "yes" },
      { question: "Plain", recommended: "no" },
      { question: "Old form", recommended: "maybe" },
    ]);
  });
});
