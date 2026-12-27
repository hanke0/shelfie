import { describe, expect, it } from "vitest";
import {
  formatPdfHighlight,
  joinPdfLines,
  mergeLineBoxes,
  parsePdfHighlight,
} from "./pdf-highlight";

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe("pdf highlight", () => {
  it("round-trips its own positions and rejects device ones", () => {
    const pages = [{ page: 2, rects: [[1, 2, 3, 4] as [number, number, number, number]] }];
    expect(parsePdfHighlight(formatPdfHighlight(pages))).toEqual(pages);
    expect(parsePdfHighlight('{"page":2,"x":1,"y":2}')).toBeNull();
    expect(parsePdfHighlight("12")).toBeNull();
    expect(parsePdfHighlight("null")).toBeNull();
  });

  it("merges fragments of a line but keeps lines and columns apart", () => {
    expect(
      mergeLineBoxes([
        box(0, 0, 50, 10),
        box(52, 1, 90, 10),
        box(90, 0, 90, 10),
        box(0, 14, 40, 24),
        box(300, 14, 340, 24),
      ]),
    ).toEqual([box(0, 0, 90, 10), box(0, 14, 40, 24), box(300, 14, 340, 24)]);
  });

  it("joins wrapped lines by script", () => {
    expect(joinPdfLines("中文第一行\n第二行")).toBe("中文第一行第二行");
    expect(joinPdfLines("first line\nsecond")).toBe("first line second");
  });
});
