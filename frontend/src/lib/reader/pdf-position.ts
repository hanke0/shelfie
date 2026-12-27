import type { ReaderStart } from "@/components/reader/types";

export function formatPdfPosition(page: number, offset: number): string {
  return `page:${page}@${Math.round(offset * 1000) / 1000}`;
}

/** 依次尝试：精确位置 → 页码（可能由 KOReader 同步而来）→ 百分比 */
export function resolvePdfStart(
  { position, page, percent }: ReaderStart,
  pageCount: number,
): { page: number; offset: number } {
  const clamp = (n: number) => Math.min(pageCount, Math.max(1, Math.round(n)));
  const exact = /^page:(\d+)@(\d+(?:\.\d+)?)$/.exec(position ?? "");
  if (exact) return { page: clamp(Number(exact[1])), offset: Math.min(1, Number(exact[2])) };
  if (page) return { page: clamp(page), offset: 0 };
  return { page: clamp(((percent ?? 0) / 100) * pageCount), offset: 0 };
}
