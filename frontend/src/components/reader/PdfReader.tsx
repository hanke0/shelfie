import { useEffect, useEffectEvent, useImperativeHandle, useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import type { BookAnnotationDto } from "@/api/generated/models";
import { annotationColor } from "@/components/BookAnnotations";
import { authHeaders, bookFileUrl, handleUnauthorized } from "@/lib/reader/fetch-book";
import {
  formatPdfHighlight,
  joinPdfLines,
  mergeLineBoxes,
  parsePdfHighlight,
  type Box,
  type PdfPageRects,
} from "@/lib/reader/pdf-highlight";
import { formatPdfPosition, resolvePdfStart } from "@/lib/reader/pdf-position";
import { READER_THEMES } from "@/lib/reader/settings";
import { visibleBox, watchSelection } from "./selection";
import { attachTap } from "./tap";
import type { ReaderSelection, ReaderViewProps, TapZone, TocEntry } from "./types";
import styles from "./Reader.module.css";

/** 单次 Range 请求大小；默认 64KB 对扫描版大文件会产生过多往返 */
const RANGE_CHUNK_SIZE = 512 * 1024;
const MIN_SCALE = 0.25;
const MAX_SCALE = 5;

type Outline = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>;

function flattenOutline(items: Outline | undefined, depth = 0, prefix = ""): TocEntry[] {
  return (items ?? []).flatMap((item, i) => {
    const key = `${prefix}${i}`;
    return [
      { key, label: item.title.trim() || "未命名章节", depth, target: item.dest },
      ...flattenOutline(item.items as Outline, depth + 1, `${key}.`),
    ];
  });
}

/** pdf.js 的报错是英文内部信息，转成用户能看懂的说明 */
function describeError(error: unknown): Error {
  const { name, status } = (error ?? {}) as { name?: string; status?: number };
  if (status === 401) handleUnauthorized();
  if (name === "InvalidPDFException") return new Error("PDF 文件已损坏或格式不正确");
  if (name === "PasswordException") return new Error("该 PDF 已加密，需要正确的密码才能打开");
  if (name === "ResponseException") {
    return new Error(status === 404 ? "图书文件不存在" : "图书文件加载失败");
  }
  console.error(error);
  return new Error("PDF 打开失败，请重试");
}

async function scrollToOffset(
  container: HTMLElement,
  viewer: PDFViewer,
  page: number,
  offset: number,
) {
  // 未加载的页面用首页尺寸占位，须先取得真实高度，否则按比例换算的位置会偏移
  const pdfPage = await viewer.pdfDocument!.getPage(page);
  const view = viewer.getPageView(page - 1);
  if (!view.pdfPage) view.setPdfPage(pdfPage);
  viewer.currentPageNumber = page;
  const rect = view.div.getBoundingClientRect();
  // 首页顶部保留留白，避免被顶栏遮住
  if (page === 1 && offset === 0) container.scrollTop = 0;
  else
    container.scrollTop += rect.top - container.getBoundingClientRect().top + offset * rect.height;
}

/** 选中文字在各页上的矩形；逐个文本节点取，避免把整页的容器框也算进来 */
function selectedPages(range: Range, viewer: PDFViewer): { pages: PdfPageRects[]; boxes: Box[] } {
  const pages: PdfPageRects[] = [];
  const boxes: Box[] = [];
  for (let i = 0; i < viewer.pagesCount; i++) {
    const view = viewer.getPageView(i);
    const layer = view?.textLayer?.div as HTMLElement | undefined;
    if (!layer || !range.intersectsNode(layer)) continue;
    const found: Box[] = [];
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.data.trim() || !range.intersectsNode(node)) continue;
      const part = document.createRange();
      part.setStart(node, node === range.startContainer ? range.startOffset : 0);
      part.setEnd(node, node === range.endContainer ? range.endOffset : node.data.length);
      found.push(...part.getClientRects());
    }
    const lines = mergeLineBoxes(found);
    if (!lines.length) continue;
    const { left, top, width } = view.div.getBoundingClientRect();
    const ratio = view.viewport.width / width;
    const toPdf = (x: number, y: number) =>
      view.viewport.convertToPdfPoint((x - left) * ratio, (y - top) * ratio);
    const round = (n: number) => Math.round(n * 10) / 10;
    boxes.push(...lines);
    pages.push({
      page: i + 1,
      rects: lines.map((b) => {
        const [x1, y1] = toPdf(b.left, b.top);
        const [x2, y2] = toPdf(b.right, b.bottom);
        return [round(x1), round(y1), round(x2), round(y2)];
      }),
    });
  }
  return { pages, boxes };
}

function drawPage(viewer: PDFViewer, page: number, annotations: BookAnnotationDto[]) {
  const view = viewer.getPageView(page - 1);
  if (!view?.div) return;
  view.div.querySelector(`:scope > .${styles.pdfHighlights}`)?.remove();
  const layer = document.createElement("div");
  layer.className = styles.pdfHighlights;
  const { viewport } = view;
  for (const annotation of annotations) {
    const rects = parsePdfHighlight(annotation.pos0)?.find((p) => p.page === page)?.rects;
    for (const [x1, y1, x2, y2] of rects ?? []) {
      const [ax, ay] = viewport.convertToViewportPoint(x1, y1);
      const [bx, by] = viewport.convertToViewportPoint(x2, y2);
      const mark = document.createElement("div");
      mark.dataset.annotation = String(annotation.id);
      // 用百分比，缩放过程中也能跟随页面
      Object.assign(mark.style, {
        left: `${(Math.min(ax, bx) / viewport.width) * 100}%`,
        top: `${(Math.min(ay, by) / viewport.height) * 100}%`,
        width: `${(Math.abs(bx - ax) / viewport.width) * 100}%`,
        height: `${(Math.abs(by - ay) / viewport.height) * 100}%`,
        background: annotationColor(annotation.color),
      });
      layer.append(mark);
    }
  }
  if (layer.childElementCount) view.div.append(layer);
}

interface PdfSession {
  viewer: PDFViewer;
  eventBus: EventBus;
  goToDestination: (dest: string | unknown[]) => void;
}

export function PdfReader({
  ref,
  bookId,
  start,
  settings,
  annotations,
  onScaleChange,
  ...callbacks
}: ReaderViewProps & { onScaleChange: (scale: number, preset: string | null) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<PdfSession | null>(null);
  const queryRef = useRef("");

  const emitReady = useEffectEvent(callbacks.onReady);
  const emitLocation = useEffectEvent(callbacks.onLocation);
  const emitTap = useEffectEvent(callbacks.onTap);
  const emitError = useEffectEvent(callbacks.onError);
  const emitSearch = useEffectEvent(callbacks.onSearch);
  const emitScale = useEffectEvent(onScaleChange);
  const getScale = useEffectEvent(() => settings.pdfScale);
  const getStart = useEffectEvent(() => start);
  const emitSelection = useEffectEvent(callbacks.onSelection);
  const emitAnnotationTap = useEffectEvent(callbacks.onAnnotationTap);
  const drawAnnotations = useEffectEvent((viewer: PDFViewer, page: number) =>
    drawPage(viewer, page, annotations),
  );

  useEffect(() => {
    const container = containerRef.current!;
    const abort = new AbortController();
    const { signal } = abort;
    let cleanup = () => {};

    const open = async () => {
      // 查看器组件依赖 pdfjs-dist 先行加载并挂到 globalThis.pdfjsLib
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const [web, worker] = await Promise.all([
        import("pdfjs-dist/legacy/web/pdf_viewer.mjs"),
        import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
      ]);
      signal.throwIfAborted();
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

      const assets = new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).href;
      const task = pdfjs.getDocument({
        url: bookFileUrl(bookId),
        httpHeaders: authHeaders(),
        rangeChunkSize: RANGE_CHUNK_SIZE,
        // 只取正在看的部分，不在后台拉完整个文件
        disableAutoFetch: true,
        disableStream: true,
        cMapUrl: `${assets}cmaps/`,
        standardFontDataUrl: `${assets}standard_fonts/`,
        wasmUrl: `${assets}wasm/`,
        iccUrl: `${assets}iccs/`,
      });
      cleanup = () => void task.destroy();
      task.onPassword = (submit: (password: string) => void, reason: number) => {
        const retry = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
        const password = window.prompt(retry ? "密码不正确，请重新输入" : "该 PDF 已加密，请输入密码");
        if (password === null) {
          emitError(new Error("该 PDF 已加密，需要正确的密码才能打开"));
          void task.destroy();
        } else submit(password);
      };
      const doc = await task.promise;
      signal.throwIfAborted();

      const eventBus = new web.EventBus();
      const linkService = new web.PDFLinkService({
        eventBus,
        externalLinkTarget: web.LinkTarget.BLANK,
        externalLinkRel: "noopener noreferrer",
      });
      const findController = new web.PDFFindController({ eventBus, linkService });
      const viewer = new web.PDFViewer({
        container,
        eventBus,
        linkService,
        findController,
        removePageBorders: true,
      });
      linkService.setViewer(viewer);

      let ready = false;
      let last = { page: 0, offset: 0 };
      const report = (topPage: number) => {
        const pageRect = viewer.getPageView(topPage - 1)?.div?.getBoundingClientRect();
        if (!pageRect?.height) return;
        const offset = Math.min(
          1,
          Math.max(0, (container.getBoundingClientRect().top - pageRect.top) / pageRect.height),
        );
        const page = viewer.currentPageNumber;
        // 缩放、改变窗口大小会带来微小偏移，不算翻动
        const moved =
          ready && (topPage !== last.page || Math.abs(offset - last.offset) > 0.02);
        if (moved || !ready) last = { page: topPage, offset };
        emitLocation(
          {
            percent: Math.round((page / doc.numPages) * 10_000) / 100,
            position: formatPdfPosition(topPage, offset),
            page,
            pageCount: doc.numPages,
          },
          moved,
        );
      };

      eventBus.on("updateviewarea", ({ location }: { location?: { pageNumber: number } }) => {
        if (location) report(location.pageNumber);
      });
      eventBus.on(
        "scalechanging",
        ({ scale, presetValue }: { scale: number; presetValue?: string }) =>
          emitScale(scale, presetValue ?? null),
      );
      const onMatches = ({ matchesCount }: { matchesCount: { current: number; total: number } }) =>
        emitSearch({ searching: false, ...matchesCount });
      eventBus.on("updatefindmatchescount", onMatches);
      eventBus.on(
        "updatefindcontrolstate",
        (e: { state: number; matchesCount: { current: number; total: number } }) =>
          emitSearch({ searching: e.state === web.FindState.PENDING, ...e.matchesCount }),
      );
      // 每次重新渲染（如缩放）时 pdf.js 会清掉页面里的自定义图层
      eventBus.on("pagerendered", ({ pageNumber }: { pageNumber: number }) =>
        drawAnnotations(viewer, pageNumber),
      );
      eventBus.on("pagesinit", () => {
        viewer.currentScaleValue = getScale();
        const { page, offset } = resolvePdfStart(getStart(), doc.numPages);
        scrollToOffset(container, viewer, page, offset).then(
          () =>
            requestAnimationFrame(() => {
              if (signal.aborted) return;
              report(page);
              ready = true;
              container.focus({ preventScroll: true });
            }),
          (error: unknown) => {
            if (!signal.aborted) emitError(describeError(error));
          },
        );
      });

      viewer.setDocument(doc);
      linkService.setDocument(doc);
      sessionRef.current = {
        viewer,
        eventBus,
        goToDestination: (dest) => void linkService.goToDestination(dest),
      };

      let { clientWidth: width, clientHeight: height } = container;
      const resize = new ResizeObserver(() => {
        // 开始观察时会立即回调一次，此时重设缩放会打乱初始滚动位置
        if (container.clientWidth === width && container.clientHeight === height) return;
        ({ clientWidth: width, clientHeight: height } = container);
        const value = viewer.currentScaleValue;
        if (Number.isNaN(Number(value))) viewer.currentScaleValue = value;
        viewer.update();
      });
      resize.observe(container);
      cleanup = () => {
        resize.disconnect();
        sessionRef.current = null;
        viewer.cleanup();
        void task.destroy();
      };

      const outline = await doc.getOutline().catch(() => null);
      signal.throwIfAborted();
      emitReady(flattenOutline(outline ?? undefined));
    };

    let wheelDelta = 0;
    const onWheel = (e: WheelEvent) => {
      const viewer = sessionRef.current?.viewer;
      if (!viewer || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      // pdf.js 会把缩放值舍入到 1%，触控板的微小增量需累积后再应用
      wheelDelta += e.deltaY;
      if (Math.abs(wheelDelta) < 8) return;
      const scaleFactor = Math.exp(-wheelDelta / 300);
      wheelDelta = 0;
      viewer.updateScale({
        scaleFactor,
        drawingDelay: 300,
        origin: [e.clientX, e.clientY],
      });
    };
    let pinch = 0;
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        pinch = 0;
        return;
      }
      e.preventDefault();
      const [a, b] = e.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) {
        if (Math.abs(distance / pinch - 1) < 0.03) return;
        sessionRef.current?.viewer.updateScale({
          scaleFactor: distance / pinch,
          drawingDelay: 300,
          origin: [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2],
        });
      }
      pinch = distance;
    };
    const onTouchEnd = () => {
      pinch = 0;
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("touchmove", onTouchMove, { passive: false });
    container.addEventListener("touchend", onTouchEnd);
    /** 高亮层不接收事件（否则会挡住选字和链接），点击时按坐标查找 */
    const annotationAt = (e: MouseEvent): { id: number; box: Box } | null => {
      const page = (e.target as Element | null)?.closest?.(".page");
      const marks = [...(page?.querySelectorAll<HTMLElement>("[data-annotation]") ?? [])];
      // 重叠时取最后画的（显示在最上层）
      const hit = marks.reverse().find((mark) => {
        const { left, top, right, bottom } = mark.getBoundingClientRect();
        return left <= e.clientX && e.clientX < right && top <= e.clientY && e.clientY < bottom;
      });
      if (!hit) return null;
      const box = visibleBox(
        marks
          .filter((mark) => mark.dataset.annotation === hit.dataset.annotation)
          .map((mark) => mark.getBoundingClientRect()),
        container.getBoundingClientRect(),
      );
      return box && { id: Number(hit.dataset.annotation), box };
    };
    let tapped: { id: number; box: Box } | null = null;
    const onTap = (zone: TapZone) => {
      if (tapped) emitAnnotationTap(tapped.id, tapped.box);
      else emitTap(zone);
    };
    attachTap(
      container,
      (event) => {
        tapped = annotationAt(event);
        return 0.5;
      },
      onTap,
      signal,
    );

    const readSelection = (): ReaderSelection | null => {
      const viewer = sessionRef.current?.viewer;
      const selection = document.getSelection();
      if (!viewer || !selection?.rangeCount || selection.isCollapsed) return null;
      const range = selection.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) return null;
      const text = joinPdfLines(selection.toString());
      const { pages, boxes } = selectedPages(range, viewer);
      const box = visibleBox(boxes, container.getBoundingClientRect());
      if (!text || !box) return null;
      return {
        box,
        anchor: {
          text,
          pos_format: "pdf",
          pos0: formatPdfHighlight(pages),
          pageno: pages[0].page,
        },
      };
    };
    watchSelection(document, () => emitSelection(readSelection()), signal);

    open().catch((error: unknown) => {
      if (!signal.aborted) emitError(describeError(error));
    });

    return () => {
      abort.abort();
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("touchend", onTouchEnd);
      cleanup();
    };
  }, [bookId]);

  useEffect(() => {
    const viewer = sessionRef.current?.viewer;
    if (viewer?.pagesCount && viewer.currentScaleValue !== settings.pdfScale) {
      viewer.currentScaleValue = settings.pdfScale;
    }
  }, [settings.pdfScale]);

  useEffect(() => {
    const viewer = sessionRef.current?.viewer;
    for (let page = 1; viewer && page <= viewer.pagesCount; page++) drawAnnotations(viewer, page);
  }, [annotations]);

  useImperativeHandle(ref, () => {
    const find = (type: "" | "again", findPrevious = false) =>
      sessionRef.current?.eventBus.dispatch("find", {
        source: null,
        type,
        query: queryRef.current,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious,
        matchDiacritics: false,
      });
    const next = (distance?: number) => {
      if (distance) containerRef.current?.scrollBy({ top: distance });
      else sessionRef.current?.viewer.nextPage();
    };
    const prev = (distance?: number) => {
      if (distance) containerRef.current?.scrollBy({ top: -distance });
      else sessionRef.current?.viewer.previousPage();
    };
    const goToPage = (page: number) => {
      const viewer = sessionRef.current?.viewer;
      if (viewer) viewer.currentPageNumber = Math.min(viewer.pagesCount, Math.max(1, page));
    };

    return {
      next,
      prev,
      turn: (direction) => (direction === "left" ? prev() : next()),
      goToPage,
      goToToc: ({ target }) => {
        if (target) sessionRef.current?.goToDestination(target as string | unknown[]);
      },
      goToPercent: (percent) => {
        const count = sessionRef.current?.viewer.pagesCount ?? 0;
        goToPage(Math.round((percent / 100) * count));
      },
      goToPosition: (position) => {
        const viewer = sessionRef.current?.viewer;
        if (!viewer) return;
        const { page, offset } = resolvePdfStart({ position }, viewer.pagesCount);
        void scrollToOffset(containerRef.current!, viewer, page, offset);
      },
      goToAnnotation: (annotation) => {
        const [first] = parsePdfHighlight(annotation.pos0) ?? [];
        const viewer = sessionRef.current?.viewer;
        if (!viewer || !first || first.page > viewer.pagesCount) {
          if (annotation.pageno) goToPage(annotation.pageno);
          return;
        }
        void viewer.pdfDocument!.getPage(first.page).then((page) => {
          const viewport = page.getViewport({ scale: 1 });
          const [x1, y1, x2, y2] = first.rects[0];
          const top = Math.min(
            viewport.convertToViewportPoint(x1, y1)[1],
            viewport.convertToViewportPoint(x2, y2)[1],
          );
          // 上方留出空间，避免被顶栏遮住
          const offset = Math.max(0, top / viewport.height - 0.15);
          return scrollToOffset(containerRef.current!, viewer, first.page, offset);
        });
      },
      clearSelection: () => document.getSelection()?.removeAllRanges(),
      search: (query) => {
        queryRef.current = query;
        find("");
      },
      stepSearch: (direction) => find("again", direction === -1),
      clearSearch: () => {
        queryRef.current = "";
        sessionRef.current?.eventBus.dispatch("findbarclose", { source: null });
      },
      zoom: (direction) => {
        const viewer = sessionRef.current?.viewer;
        if (!viewer) return;
        const scale = viewer.currentScale * (direction === 1 ? 1.15 : 1 / 1.15);
        viewer.currentScaleValue = String(
          Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) * 100) / 100,
        );
      },
    };
  });

  return (
    <div className={styles.stage}>
      <div
        ref={containerRef}
        className={styles.pdfContainer}
        data-invert={READER_THEMES[settings.theme].dark || undefined}
        data-tint={settings.theme === "paper" || settings.theme === "green" || undefined}
        tabIndex={0}
        aria-label="PDF 内容"
      >
        <div className="pdfViewer" />
      </div>
    </div>
  );
}
