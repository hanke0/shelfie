import { describe, expect, it } from "vitest";
import { formatPdfPosition, resolvePdfStart } from "./pdf-position";

describe("resolvePdfStart", () => {
  it("restores the exact saved position", () => {
    expect(resolvePdfStart({ position: formatPdfPosition(12, 0.35) }, 100)).toEqual({
      page: 12,
      offset: 0.35,
    });
  });

  it("falls back to page, then percent, then the first page", () => {
    const foreign = "/body/DocFragment[3]";
    expect(resolvePdfStart({ position: foreign, page: 7, percent: 50 }, 100).page).toBe(7);
    expect(resolvePdfStart({ position: foreign, percent: 50 }, 100).page).toBe(50);
    expect(resolvePdfStart({}, 100)).toEqual({ page: 1, offset: 0 });
  });

  it("clamps to the document", () => {
    expect(resolvePdfStart({ position: "page:500@0.2" }, 100).page).toBe(100);
  });
});
