import { describe, expect, it } from "vitest";
import { locateXPointer, rangeToXPointers, xpointersToRange, xpointerSection } from "./xpointer";

const parse = (body: string) =>
  new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");

function select(doc: Document, start: [Node, number], end: [Node, number]) {
  const range = doc.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return range;
}

const PREFIX = "/body/DocFragment[3]/body";

describe("xpointer", () => {
  it("counts same-name siblings and omits the index when unique", () => {
    const doc = parse("<div><h1>T</h1><p>one</p><p>two words</p></div>");
    const text = doc.querySelectorAll("p")[1].firstChild!;
    const pos = rangeToXPointers(select(doc, [text, 4], [text, 9]), 2)!;
    expect(pos).toEqual({
      pos0: `${PREFIX}/div/p[2]/text().4`,
      pos1: `${PREFIX}/div/p[2]/text().9`,
    });
    expect(xpointersToRange(doc, pos.pos0, pos.pos1)!.toString()).toBe("words");
  });

  it("collapses whitespace and counts code points", () => {
    const doc = parse("<p>a \n  𠮷b   c</p>");
    const text = doc.querySelector("p")!.firstChild as Text;
    const at = text.data.indexOf("b");
    const pos = rangeToXPointers(select(doc, [text, at], [text, text.length]), 2)!;
    // "a 𠮷b c"
    expect(pos.pos0).toBe(`${PREFIX}/p/text().3`);
    expect(pos.pos1).toBe(`${PREFIX}/p/text().6`);
    expect(xpointersToRange(doc, pos.pos0, pos.pos1)!.toString()).toBe("b   c");
  });

  it("indexes text split by inline elements, skipping a blank block start", () => {
    const doc = parse("<p>\n <b>bold</b> mid <i>it</i> tail</p>");
    const p = doc.querySelector("p")!;
    const bold = p.querySelector("b")!.firstChild!;
    const pos = rangeToXPointers(select(doc, [bold, 1], [p.lastChild!, 5]), 2)!;
    expect(pos).toEqual({
      pos0: `${PREFIX}/p/b/text().1`,
      pos1: `${PREFIX}/p/text()[2].5`,
    });
    expect(xpointersToRange(doc, pos.pos0, pos.pos1)!.toString()).toBe("old mid it tail");
  });

  it("snaps element boundaries to the text inside the selection", () => {
    const doc = parse("<p>one</p>\n<p>two</p>");
    const [, second] = doc.querySelectorAll("p");
    const one = doc.querySelector("p")!.firstChild!;
    const pos = rangeToXPointers(select(doc, [one, 0], [second, 0]), 2)!;
    expect(pos.pos1).toBe(`${PREFIX}/p[1]/text().3`);
  });

  it("reads the explicit-index form of newer crengine versions", () => {
    const doc = parse("<div><p>hello</p></div>");
    const base = "/body[1]/DocFragment[3]/body[1]/div[1]/p[1]/text()[1]";
    expect(xpointersToRange(doc, `${base}.1`, `${base}.4`)!.toString()).toBe("ell");
    expect(xpointerSection(`${base}.1`)).toBe(2);
    expect(xpointerSection("/body/DocFragment/body/p/text().0")).toBe(0);
    expect(xpointerSection("/html/body/p/text().0")).toBeNull();
  });

  it("treats a comment as a text boundary", () => {
    const doc = parse("<p>one<!-- x -->two</p>");
    const two = doc.querySelector("p")!.lastChild!;
    const pos = rangeToXPointers(select(doc, [two, 0], [two, 3]), 2)!;
    expect(pos.pos0).toBe(`${PREFIX}/p/text()[2].0`);
  });

  it("falls back to a unique text match when the position is off", () => {
    const doc = parse("<p>alpha beta</p><p>gamma gamma</p>");
    const off = { pos0: `${PREFIX}/p[1]/text().0`, pos1: `${PREFIX}/p[1]/text().3` };
    expect(locateXPointer(doc, { ...off, text: "beta" })!.toString()).toBe("beta");
    expect(locateXPointer(doc, { ...off, text: "gamma" })).toBeNull();
    expect(locateXPointer(doc, { ...off, text: "missing" })).toBeNull();
  });

  it("returns null when the document does not match", () => {
    const doc = parse("<p>x</p>");
    expect(xpointersToRange(doc, `${PREFIX}/p[9]/text().0`, `${PREFIX}/p/text().1`)).toBeNull();
  });
});
