import { describe, expect, it } from "vitest";
import { parseDecisionsBlock } from "../src/main/decisions-block";

const parse = (text: string) => parseDecisionsBlock(text, "s:m");

describe("parseDecisionsBlock", () => {
  it("reads options, recommended answers, and gives ids in order", () =>
    expect(
      parse(
        "Done with the API.\n\n## Open decisions\n- Close PR 19 before merge? — Options: yes / no — Recommended: yes\n- Which name goes on the invoice? — Recommended: Acme Corp\n",
      ),
    ).toEqual([
      { id: "s:m:0", question: "Close PR 19 before merge?", options: ["yes", "no"], recommended: "yes" },
      { id: "s:m:1", question: "Which name goes on the invoice?", options: [], recommended: "Acme Corp" },
    ]));

  it("a line with no Recommended keeps its question, with no recommended answer", () =>
    expect(parse("## Open decisions\n- Which DB? — Options: pg / sqlite")).toEqual([
      { id: "s:m:0", question: "Which DB?", options: ["pg", "sqlite"], recommended: null },
    ]));

  it("an empty Recommended is null", () => expect(parse("## Open decisions\n- Go? — Recommended:")[0].recommended).toBeNull());

  it("the heading is case-insensitive and a wrapped line continues", () =>
    expect(parse("## open DECISIONS\n- Ship it\n  today? — Recommended: yes")[0].question).toBe("Ship it today?"));

  it.each([
    ["no block", "All done. Anything else?"],
    ["an empty block", "## Open decisions\n"],
    ["a block with no bullet lines", "## Open decisions\nNothing to decide."],
    ["a block that is not the last heading", "## Open decisions\n- Go? — Recommended: yes\n\n## Summary\n- done"],
    ["a block inside a code fence", "Format:\n```\n## Open decisions\n- Go? — Recommended: yes\n```\n"],
  ])("%s gives no Open decisions", (_, text) => expect(parse(text)).toEqual([]));

  it("Recommended before Options also parses", () =>
    expect(parse("## Open decisions\n- Push? — Recommended: no — Options: yes / no")[0]).toEqual({
      id: "s:m:0", question: "Push?", options: ["yes", "no"], recommended: "no",
    }));

  it("an empty bullet is not a decision, and the ids stay in order", () =>
    expect(parse("## Open decisions\n- \n- Go? — Recommended: yes").map((d) => d.id)).toEqual(["s:m:0"]));

  it("a code fence that is not closed before the block hides it", () =>
    expect(parse("```\nlog\n## Open decisions\n- Go? — Recommended: yes")).toEqual([]));

  it("a level 3 heading after the block does not end it", () =>
    expect(parse("## Open decisions\n- Go? — Recommended: yes\n### note")).toHaveLength(1));
});
