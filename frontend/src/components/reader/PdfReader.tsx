import { useEffect, useEffectEvent, useImperativeHandle, useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import { authHeaders, bookFileUrl, handleUnauthorized } from "@/lib/reader/fetch-book";
import { formatPdfPosition, resolvePdfStart } from "@/lib/reader/pdf-position";
import { READER_THEMES } from "@/lib/reader/settings";
import { attachTap } from "./tap";
import type { ReaderViewProps, TocEntry } from "./types";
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
    attachTap(container, () => 0.5, emitTap, signal);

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
