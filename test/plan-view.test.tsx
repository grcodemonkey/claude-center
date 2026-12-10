import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PlanMarkdown } from "../src/renderer/src/PlanView";

const html = (md: string) => renderToStaticMarkup(<PlanMarkdown markdown={md} />);

it("renders untrusted plan text with no live HTML or script URLs", () => {
  const out = html(
    'Hi <script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[x](javascript:alert(1)) [y](https://example.com)',
  );
  expect(out).not.toMatch(/<script/i);
  expect(out).not.toMatch(/<img/i);
  expect(out).not.toMatch(/javascript:/i);
  expect(out).toContain('href="https://example.com" target="_blank"');
});

it("shows <sessionId> as text", () => expect(html("Send to <sessionId> now")).toContain("&lt;sessionId&gt;"));

it("renders a GFM table", () => expect(html("| a | b |\n| - | - |\n| 1 | 2 |")).toMatch(/<table>[\s\S]*<td>1<\/td>/));
