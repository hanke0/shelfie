import type { TapZone } from "./types";

const INTERACTIVE = "a[href], button, input, select, textarea, label, audio, video, summary";
const EDGE = 0.25;
/** 等待以排除双击选词 */
const DOUBLE_CLICK_MS = 220;

export function tapZone(fraction: number): TapZone {
  return fraction < EDGE ? "left" : fraction > 1 - EDGE ? "right" : "center";
}

/** 识别「点一下」：排除点链接、选中文字、取消选区与双击 */
export function attachTap(
  target: Document | HTMLElement,
  positionOf: (event: MouseEvent) => number,
  onTap: (zone: TapZone) => void,
  signal?: AbortSignal,
) {
  const doc = target instanceof HTMLElement ? target.ownerDocument : target;
  const hasSelection = () => doc.getSelection()?.isCollapsed === false;
  let hadSelection = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  target.addEventListener("pointerdown", () => {
    hadSelection = hasSelection();
  }, { signal });
  target.addEventListener("click", (e) => {
    const event = e as MouseEvent;
    clearTimeout(timer);
    if (event.detail > 1 || event.button !== 0 || event.defaultPrevented) return;
    if (hadSelection || hasSelection()) return;
    // 事件可能来自 iframe，不能用 instanceof Element
    if ((event.target as Element | null)?.closest?.(INTERACTIVE)) return;
    const zone = tapZone(positionOf(event));
    timer = setTimeout(() => {
      if (!hasSelection()) onTap(zone);
    }, DOUBLE_CLICK_MS);
  }, { signal });
}
