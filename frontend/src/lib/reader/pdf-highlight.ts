/** 网页 PDF 标注位置（`pos0`）：逐页逐行的矩形，PDF 用户空间坐标，与缩放和旋转无关 */
export interface PdfPageRects {
  page: number;
  rects: [x1: number, y1: number, x2: number, y2: number][];
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const formatPdfHighlight = (pages: PdfPageRects[]) => JSON.stringify({ pages });

/** 设备同步来的 PDF 位置格式不同，返回 null */
export function parsePdfHighlight(pos: string): PdfPageRects[] | null {
  try {
    const { pages } = JSON.parse(pos) as { pages?: PdfPageRects[] };
    const valid =
      Array.isArray(pages) &&
      pages.length > 0 &&
      pages.every(
        ({ page, rects }) =>
          Number.isInteger(page) &&
          Array.isArray(rects) &&
          rects.length > 0 &&
          rects.every((r) => r.length === 4 && r.every(Number.isFinite)),
      );
    return valid ? pages : null;
  } catch {
    return null;
  }
}

/** 合并同一行内相邻的文字片段，避免半透明色块重叠或断开 */
export function mergeLineBoxes(boxes: Box[]): Box[] {
  const merged: Box[] = [];
  for (const box of boxes) {
    if (box.right - box.left < 0.5 || box.bottom - box.top < 0.5) continue;
    const last = merged[merged.length - 1];
    if (last) {
      const height = Math.min(last.bottom - last.top, box.bottom - box.top);
      const overlap = Math.min(last.bottom, box.bottom) - Math.max(last.top, box.top);
      const gap = Math.max(box.left - last.right, last.left - box.right);
      if (overlap > height / 2 && gap < height * 1.5) {
        last.left = Math.min(last.left, box.left);
        last.top = Math.min(last.top, box.top);
        last.right = Math.max(last.right, box.right);
        last.bottom = Math.max(last.bottom, box.bottom);
        continue;
      }
    }
    merged.push({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
  }
  return merged;
}

const CJK = "[\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\uff00-\\uffef]";
const CJK_BREAK = new RegExp(`(${CJK})\\s*\\n\\s*(?=${CJK})`, "g");

/** PDF 每行末尾都有换行：中日韩文字直接相连，其他语言换成空格 */
export const joinPdfLines = (text: string) =>
  text.replace(CJK_BREAK, "$1").replace(/\s+/g, " ").trim();
