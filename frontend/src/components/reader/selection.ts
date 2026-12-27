import type { Box } from "@/lib/reader/pdf-highlight";

const SETTLE_MS = 250;

/** 选区停止变化且手指 / 鼠标松开后回调一次 */
export function watchSelection(doc: Document, onSettle: () => void, signal: AbortSignal) {
  let pressed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    if (!pressed) timer = setTimeout(onSettle, SETTLE_MS);
  };
  const release = () => {
    if (!pressed) return;
    pressed = false;
    schedule();
  };
  doc.addEventListener("pointerdown", () => (pressed = true), { signal });
  // 触屏拖动选区手柄时浏览器会接管手势，只触发 pointercancel
  for (const type of ["pointerup", "pointercancel"]) doc.addEventListener(type, release, { signal });
  doc.addEventListener("selectionchange", schedule, { signal });
  signal.addEventListener("abort", () => clearTimeout(timer));
}

/** 各矩形在 `bounds` 内可见部分的外框；都不可见时返回 null */
export function visibleBox(rects: Iterable<Box>, bounds: Box, dx = 0, dy = 0): Box | null {
  let box: Box | null = null;
  for (const rect of rects) {
    const left = Math.max(bounds.left, rect.left + dx);
    const top = Math.max(bounds.top, rect.top + dy);
    const right = Math.min(bounds.right, rect.right + dx);
    const bottom = Math.min(bounds.bottom, rect.bottom + dy);
    if (left >= right || top >= bottom) continue;
    box = box
      ? {
          left: Math.min(box.left, left),
          top: Math.min(box.top, top),
          right: Math.max(box.right, right),
          bottom: Math.max(box.bottom, bottom),
        }
      : { left, top, right, bottom };
  }
  return box;
}
