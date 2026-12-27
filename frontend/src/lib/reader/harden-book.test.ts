import { describe, expect, it } from "vitest";
import { hardenMarkup } from "./harden-book";

const XHTML = (body: string, head = "<head><title>t</title></head>") =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink">${head}<body>${body}</body></html>`;

describe("hardenMarkup", () => {
  it("injects the CSP before anything else in head, creating head when missing", () => {
    for (const source of [XHTML("<p>a</p>"), XHTML("<p>a</p>", "")]) {
      const doc = new DOMParser().parseFromString(
        hardenMarkup(source, "application/xhtml+xml"),
        "application/xhtml+xml",
      );
      const first = doc.querySelector("head")!.firstElementChild!;
      expect(first.getAttribute("http-equiv")).toBe("Content-Security-Policy");
      expect(first.getAttribute("content")).toContain("default-src 'none'");
    }
  });

  it("neutralises scripts, handlers and dangerous URLs", () => {
    const out = hardenMarkup(
      XHTML(`<script src="x.js">steal()</script><img src="a.png" onerror="steal()"/>
        <a href=" java&#10;script:steal()">x</a>
        <svg xmlns="http://www.w3.org/2000/svg" onload="steal()"><a xlink:href="javascript:steal()"/></svg>
        <iframe src="data:text/html,steal()"/>`),
      "application/xhtml+xml",
    );
    expect(out).not.toContain("steal");
    expect(out).not.toContain("x.js");
    expect(out).toContain('src="a.png"');
  });

  it("keeps element structure so saved CFIs stay valid", () => {
    const body = "<p>1</p><script>x</script><p id='b'>2</p>";
    const doc = new DOMParser().parseFromString(hardenMarkup(body, "text/html"), "text/html");
    expect(Array.from(doc.body.children, (el) => el.localName)).toEqual(["p", "script", "p"]);
  });

  it("keeps ordinary links and quirks mode", () => {
    const out = hardenMarkup('<a href="https://example.com">x</a>', "text/html");
    expect(out).toContain('href="https://example.com"');
    expect(out).not.toMatch(/^<!DOCTYPE/i);
  });
});
