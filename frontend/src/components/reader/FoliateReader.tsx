import { useEffect, useEffectEvent, useImperativeHandle, useRef } from "react";
import { fetchBookFile } from "@/lib/reader/fetch-book";
import { findInDocument } from "@/lib/reader/search";
import { bookStyles, type ReaderSettings } from "@/lib/reader/settings";
import { attachTap } from "./tap";
import type { ReaderViewProps, SearchHit, TocEntry } from "./types";
import styles from "./Reader.module.css";

const MAX_HITS = 300;
/** 触控板惯性滚动会产生连续事件流，间隔小于此值视为同一次滚动，只翻一页 */
const WHEEL_GAP_MS = 120;

function flattenToc(items: FoliateTocItem[] | null | undefined, depth = 0): TocEntry[] {
  return (items ?? []).flatMap((item) => [
    {
      key: String(item.id),
      label: item.label?.trim() || "未命名章节",
      depth,
      target: item.href,
    },
    ...flattenToc(item.subitems, depth + 1),
  ]);
}

function applySettings(view: FoliateView, settings: ReaderSettings) {
  const { renderer } = view;
  renderer.setAttribute("flow", settings.flow);
  renderer.setAttribute("margin", "56px");
  renderer.setAttribute("gap", "6%");
  renderer.setAttribute("max-inline-size", `${settings.columnWidth}px`);
  renderer.setStyles?.(bookStyles(settings));
}

function openExternal(href: string) {
  // 只放行网页与邮件链接：`javascript:` 会以本站身份执行
  if (/^(https?|mailto):/i.test(href.trim())) window.open(href, "_blank", "noopener,noreferrer");
}

function isAtBookEnd({ renderer, book }: FoliateView, sectionIndex: number): boolean {
  return (
    sectionIndex === book.sections.length - 1 &&
    renderer.end !== undefined &&
    renderer.viewSize !== undefined &&
    renderer.viewSize - renderer.end < 4
  );
}

export function FoliateReader({
  ref,
  bookId,
  format,
  start,
  settings,
  ...callbacks
}: ReaderViewProps & { format: "epub" | "mobi" }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateView | null>(null);
  const searchRef = useRef<AbortController | null>(null);
  const highlightRef = useRef<string | null>(null);

  const emitReady = useEffectEvent(callbacks.onReady);
  const emitLocation = useEffectEvent(callbacks.onLocation);
  const emitTap = useEffectEvent(callbacks.onTap);
  const emitKeyDown = useEffectEvent(callbacks.onKeyDown);
  const emitLoadProgress = useEffectEvent(callbacks.onLoadProgress);
  const emitError = useEffectEvent(callbacks.onError);
  const getSettings = useEffectEvent(() => settings);
  const getStart = useEffectEvent(() => start);

  useEffect(() => {
    const host = hostRef.current!;
    const abort = new AbortController();
    const { signal } = abort;
    let view: FoliateView | null = null;
    let book: FoliateBook | null = null;
    let ready = false;

    const reportLocation = (moved: boolean) => {
      const location = view?.lastLocation;
      if (!view || !location) return;
      const { renderer } = view;
      const scrolled = renderer.getAttribute("flow") === "scrolled";
      const fraction =
        scrolled && !view.isFixedLayout && isAtBookEnd(view, location.section?.current ?? -1)
          ? 1
          : (location.fraction ?? 0);
      const { page, pages } = renderer;
      emitLocation(
        {
          percent: Math.round(Math.min(1, Math.max(0, fraction)) * 10_000) / 100,
          position: location.cfi,
          label: location.tocItem?.label?.trim(),
          tocKey: location.tocItem ? String(location.tocItem.id) : undefined,
          // foliate 在每章首尾各留一个空白页
          sectionPages:
            !scrolled && page && pages && pages > 2
              ? `${Math.min(page, pages - 2)} / ${pages - 2}`
              : undefined,
        },
        moved,
      );
    };

    let lastWheel = 0;
    const onWheel = (e: WheelEvent) => {
      if (!view || view.renderer.getAttribute("flow") === "scrolled" || e.ctrlKey) return;
      const isNewGesture = e.timeStamp - lastWheel > WHEEL_GAP_MS;
      lastWheel = e.timeStamp;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (isNewGesture && delta) void (delta > 0 ? view.next() : view.prev());
    };

    const positionInHost = (clientX: number) => {
      const rect = host.getBoundingClientRect();
      return (clientX - rect.left) / rect.width;
    };

    const open = async () => {
      const [file, { openEbook }] = await Promise.all([
        fetchBookFile(bookId, { signal, onProgress: emitLoadProgress }),
        import("@/lib/reader/open-ebook"),
        import("foliate-js/view.js"),
      ]);
      signal.throwIfAborted();
      book = await openEbook(file, format);
      signal.throwIfAborted();

      view = document.createElement("foliate-view") as FoliateView;
      view.className = styles.foliate;
      view.addEventListener("load", (e) => {
        const { doc } = (e as CustomEvent<{ doc: Document }>).detail;
        doc.addEventListener("keydown", emitKeyDown);
        doc.addEventListener("wheel", onWheel, { passive: true });
        attachTap(
          doc,
          // 分页时 iframe 比视口宽得多，需换算成屏幕上的位置
          (event) =>
            positionInHost(
              event.clientX + (doc.defaultView?.frameElement?.getBoundingClientRect().left ?? 0),
            ),
          emitTap,
        );
      });
      view.addEventListener("external-link", (e) => {
        e.preventDefault();
        openExternal((e as CustomEvent<{ href_: string }>).detail.href_);
      });
      const { Overlayer } = await import("foliate-js/overlayer.js");
      view.addEventListener("draw-annotation", (e) => {
        const { draw } = (
          e as CustomEvent<{ draw: (fn: typeof Overlayer.highlight, options: object) => void }>
        ).detail;
        draw(Overlayer.highlight, { color: "#e8a33d" });
      });
      view.addEventListener("wheel", onWheel, { passive: true });
      attachTap(view, (event) => positionInHost(event.clientX), emitTap);

      host.replaceChildren(view);
      await view.open(book);
      signal.throwIfAborted();
      viewRef.current = view;
      applySettings(view, getSettings());
      // view 自身的监听器先注册，此时 lastLocation 已更新
      view.renderer.addEventListener("relocate", (e) => {
        const { reason } = (e as CustomEvent<FoliateRelocateDetail>).detail;
        reportLocation(ready && reason !== "anchor");
      });

      const { position, percent } = getStart();
      if (position?.startsWith("epubcfi(")) {
        // 文件被替换后旧 CFI 可能失效，退回到百分比
        await view.init({ lastLocation: position }).catch((e) => console.warn(e));
      }
      if (!view.lastLocation) {
        if (percent && percent > 0) await view.goToFraction(Math.min(percent / 100, 0.9999));
        else await view.init({});
      }
      signal.throwIfAborted();
      ready = true;
      emitReady(flattenToc(book.toc));
      reportLocation(false);
    };

    open().catch((error: unknown) => {
      if (!signal.aborted) emitError(error);
    });

    return () => {
      abort.abort();
      searchRef.current?.abort();
      viewRef.current = null;
      highlightRef.current = null;
      try {
        view?.close();
      } catch {
        /* 首章尚未渲染时 foliate 的 close 会抛错 */
      }
      view?.remove();
      book?.destroy?.();
    };
  }, [bookId, format]);

  useEffect(() => {
    if (viewRef.current) applySettings(viewRef.current, settings);
  }, [settings]);

  useImperativeHandle(ref, () => {
    const setHighlight = async (cfi: string | null) => {
      const view = viewRef.current;
      const previous = highlightRef.current;
      highlightRef.current = cfi;
      if (!view || view.isFixedLayout) return;
      if (previous) await view.deleteAnnotation({ value: previous });
      if (cfi) await view.addAnnotation({ value: cfi });
    };

    const search = async (query: string) => {
      const view = viewRef.current;
      searchRef.current?.abort();
      if (!view) return;
      const { signal } = (searchRef.current = new AbortController());
      const hits: SearchHit[] = [];
      callbacks.onSearch({ searching: true, total: 0, hits: [] });
      for (const [index, section] of view.book.sections.entries()) {
        if (!section.createDocument || hits.length >= MAX_HITS) continue;
        try {
          const doc = await section.createDocument();
          if (signal.aborted) return;
          const found = findInDocument(doc, query, MAX_HITS - hits.length);
          if (!found.length) continue;
          for (const { range, ...text } of found) {
            hits.push({ key: view.getCFI(index, range), ...text });
          }
          callbacks.onSearch({ searching: true, total: hits.length, hits: [...hits] });
        } catch (error) {
          console.warn(`搜索第 ${index} 节失败`, error);
        }
        // 让出主线程，避免大部头搜索时界面卡住
        await new Promise((resolve) => setTimeout(resolve));
        if (signal.aborted) return;
      }
      callbacks.onSearch({
        searching: false,
        total: hits.length,
        hits,
        truncated: hits.length >= MAX_HITS,
      });
    };

    return {
      next: (distance) => void viewRef.current?.next(distance),
      prev: (distance) => void viewRef.current?.prev(distance),
      turn: (direction) =>
        void (direction === "left" ? viewRef.current?.goLeft() : viewRef.current?.goRight()),
      goToToc: ({ target }) => {
        if (typeof target === "string") void viewRef.current?.goTo(target);
      },
      goToPercent: (percent) => void viewRef.current?.goToFraction(percent / 100),
      goToPosition: (position) => void viewRef.current?.goTo(position),
      search: (query) => void search(query),
      goToHit: (hit) => void viewRef.current?.goTo(hit.key).then(() => setHighlight(hit.key)),
      clearSearch: () => {
        searchRef.current?.abort();
        void setHighlight(null);
      },
    };
  });

  return <div ref={hostRef} className={styles.stage} />;
}
