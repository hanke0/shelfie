import { useLayoutEffect, type RefObject } from "react";
import type { Box } from "@/lib/reader/pdf-highlight";

const GAP = 12;
const EDGE = 8;

/** 将浮窗放在 `box` 旁并保持在屏幕内；`content` 变化（尺寸可能改变）时重新计算 */
export function usePopoverPosition(
  ref: RefObject<HTMLElement | null>,
  box: Box,
  content: unknown,
) {
  // 优先放在下方：手机系统自带的选字菜单通常在上方
  useLayoutEffect(() => {
    const el = ref.current!;
    const { offsetWidth: width, offsetHeight: height } = el;
    const below = box.bottom + GAP;
    const above = box.top - GAP - height;
    const top = below + height <= window.innerHeight - EDGE || above < EDGE ? below : above;
    const left = (box.left + box.right) / 2 - width / 2;
    el.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE))}px`;
    el.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE))}px`;
  }, [ref, box, content]);
}
