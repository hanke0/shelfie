import { beforeEach, expect, it, vi } from "vitest";
import { attachTap, tapZone } from "./tap";

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<p>text</p><a href="#x"><b>link</b></a>`;
});

function setup() {
  const onTap = vi.fn();
  const abort = new AbortController();
  attachTap(document, (e) => e.clientX / 100, onTap, abort.signal);
  return { onTap, abort };
}
const click = (selector: string, init: MouseEventInit = {}) =>
  document
    .querySelector(selector)!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, ...init }));

it("maps positions to zones", () => {
  expect([0.1, 0.5, 0.9].map(tapZone)).toEqual(["left", "center", "right"]);
});

it("reports a single tap but not links or double clicks", () => {
  const { onTap, abort } = setup();
  click("p", { clientX: 90 });
  vi.runAllTimers();
  expect(onTap).toHaveBeenCalledExactlyOnceWith("right");

  click("b", { clientX: 90 });
  click("p", { clientX: 90 });
  click("p", { clientX: 90, detail: 2 });
  vi.runAllTimers();
  expect(onTap).toHaveBeenCalledTimes(1);
  abort.abort();
});
