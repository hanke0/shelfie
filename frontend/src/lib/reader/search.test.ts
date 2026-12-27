import { describe, expect, it } from "vitest";
import { findInDocument } from "./search";

const parse = (body: string) => new DOMParser().parseFromString(body, "text/html");

describe("findInDocument", () => {
  it("ignores case and matches across inline elements", () => {
    const [hit, ...rest] = findInDocument(parse("<p>The Qu<b>ick</b> fox</p>"), "quick", 10);
    expect(rest).toEqual([]);
    expect(hit.range.toString()).toBe("Quick");
    expect(hit).toMatchObject({ before: "The ", match: "Quick", after: " fox" });
  });

  it("finds every occurrence up to the limit", () => {
    const doc = parse("<p>书书</p><p>书</p>");
    expect(findInDocument(doc, "书", 10)).toHaveLength(3);
    expect(findInDocument(doc, "书", 2)).toHaveLength(2);
  });

  it("skips script and style text", () => {
    expect(findInDocument(parse("<style>foo</style><script>foo</script>bar"), "foo", 9)).toEqual([]);
  });
});
