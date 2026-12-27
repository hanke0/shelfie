import { describe, expect, it } from "vitest";
import {
  bookStyles,
  DEFAULT_READER_SETTINGS,
  loadReaderSettings,
  normalizeSettings,
  saveReaderSettings,
} from "./settings";

describe("reader settings", () => {
  it("round-trips through localStorage", () => {
    const settings = { ...DEFAULT_READER_SETTINGS, theme: "dark", fontSize: 22 } as const;
    saveReaderSettings(settings);
    expect(loadReaderSettings()).toEqual(settings);
  });

  it("falls back to defaults on corrupt storage", () => {
    localStorage.setItem("shelfie_reader_settings", "{oops");
    expect(loadReaderSettings()).toEqual(DEFAULT_READER_SETTINGS);
  });

  it("rejects unknown values and clamps numbers", () => {
    expect(
      normalizeSettings({ theme: "toString", font: 3, fontSize: 999, lineHeight: "2", pdfScale: "x" }),
    ).toEqual({ ...DEFAULT_READER_SETTINGS, fontSize: 36 });
  });

  it("only overrides the book's own colours outside the light theme", () => {
    const rule = "background-color: transparent";
    expect(bookStyles({ ...DEFAULT_READER_SETTINGS, theme: "light" })).not.toContain(rule);
    expect(bookStyles({ ...DEFAULT_READER_SETTINGS, theme: "dark" })).toContain(rule);
  });
});
