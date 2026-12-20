import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import RichText from "../src/components/RichText";

it("renders model headings, weights, steps and tables without front matter", () => {
  const result = renderToStaticMarkup(<RichText text={"---\ntags: example\n---\n# Sakura\n\n**CFG**\n\n- 8 steps\n\n|file|\n|---|\n|Q8_0|"} />);
  for (const part of ["<h1>Sakura", "<strong>CFG", "<li>8 steps", "<table>", "Q8_0"]) expect(result).toContain(part);
  expect(result).not.toContain("tags:");
});

it("keeps web links, not HTML, remote images or app commands", () => {
  const result = renderToStaticMarkup(<RichText text={"[guide](https://example.org) [local](file:///tmp/x) [bad](javascript:alert) ![x](https://example.org/pixel) <img src=x>"} />);
  expect(result.match(/<a /g)).toHaveLength(1);
  expect(result).toContain('rel="noopener noreferrer"');
  expect(result).not.toMatch(/<img|file:|javascript:|pixel/);
});
