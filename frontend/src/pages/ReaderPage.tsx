import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  createBookAnnotation,
  deleteBookAnnotation,
  getGetBookQueryKey,
  getListBookAnnotationsQueryKey,
  updateBookAnnotation,
  updateProgress,
  useGetBook,
  useListBookAnnotations,
} from "@/api/generated/books/books";
import { getListMyReadingHistoryQueryKey } from "@/api/generated/users/users";
import type { BookAnnotationDto, BookDetail } from "@/api/generated/models";
import { AnnotationPopover } from "@/components/reader/AnnotationPopover";
import { FoliateReader } from "@/components/reader/FoliateReader";
import { FootnotePopover } from "@/components/reader/FootnotePopover";
import { PdfReader } from "@/components/reader/PdfReader";
import { ReaderIcon } from "@/components/reader/ReaderIcon";
import {
  AnnotationsPanel,
  ReaderPanel,
  SearchPanel,
  SettingsPanel,
  TocPanel,
} from "@/components/reader/ReaderPanels";
import type {
  ReaderFootnote,
  ReaderHandle,
  ReaderLocation,
  ReaderSelection,
  SearchState,
  TapZone,
  TocEntry,
} from "@/components/reader/types";
import styles from "@/components/reader/Reader.module.css";
import { useToast } from "@/context/ToastContext";
import { useApiAction } from "@/hooks/useApiAction";
import { formatApiError } from "@/lib/api-error";
import { useStoredUser } from "@/lib/auth";
import { downloadBookFile } from "@/lib/download";
import type { Box } from "@/lib/reader/pdf-highlight";
import {
  pickStartProgress,
  ProgressSaver,
  readLocalProgress,
  writeLocalProgress,
  type SyncStatus,
} from "@/lib/reader/progress";
import {
  loadReaderSettings,
  READER_THEMES,
  saveReaderSettings,
  type ReaderSettings,
} from "@/lib/reader/settings";

type PanelName = "toc" | "search" | "annotations" | "settings";
type AnnotationTarget = { selection: ReaderSelection } | { id: number; box: Box };

const NO_ANNOTATIONS: BookAnnotationDto[] = [];

const LINE_STEP = 80;
/** 操作工具栏后的这段时间内，位置变化不触发自动隐藏 */
const CHROME_GRACE_MS = 1500;
const isNarrow = () => window.matchMedia?.("(max-width: 640px)").matches ?? false;

function fileFormat(book: BookDetail): string {
  return book.book_file_path.split(".").pop()?.toLowerCase() ?? "";
}

/** 从站内进入则后退，直接打开链接时回到详情页 */
function useLeaveReader(bookId: string) {
  const navigate = useNavigate();
  const { key } = useLocation();
  return () => {
    if (key === "default") navigate(`/books/${bookId}`, { replace: true });
    else navigate(-1);
  };
}

export function ReaderPage() {
  const { id = "" } = useParams();
  const user = useStoredUser();
  const leave = useLeaveReader(id);
  // 起始位置必须取最新进度（可能刚在其他设备读过），不能用缓存
  const { data, error, isFetchedAfterMount, refetch } = useGetBook(id, {
    query: { staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false },
  });

  if (data && isFetchedAfterMount) {
    return <Reader key={id} book={data} userId={user?.id ?? ""} onLeave={leave} />;
  }
  return (
    <div className={styles.root}>
      {error && isFetchedAfterMount ? (
        <div className={styles.message} role="alert">
          <p>{formatApiError(error, "图书加载失败")}</p>
          <div className={styles.messageActions}>
            <button type="button" className="btn" onClick={() => void refetch()}>
              重试
            </button>
            <button type="button" className="btn btn-ghost" onClick={leave}>
              返回
            </button>
          </div>
        </div>
      ) : (
        <p className={styles.message}>正在打开…</p>
      )}
    </div>
  );
}

function useProgressSync(book: BookDetail, userId: string) {
  const qc = useQueryClient();
  const saverRef = useRef<ProgressSaver | null>(null);
  const [status, setStatus] = useState<SyncStatus>("idle");
  const { id } = book;
  const [start] = useState(() =>
    pickStartProgress(
      book.metadata.reading_progress,
      book.last_read_at,
      readLocalProgress(userId, id),
    ),
  );

  useEffect(() => {
    let left = false;
    const refreshLists = () => {
      for (const queryKey of [
        ["/home"],
        ["/books"],
        [`/books/${id}/reading-summary`],
        getListMyReadingHistoryQueryKey(),
      ]) {
        void qc.invalidateQueries({ queryKey });
      }
    };
    const saver = new ProgressSaver({
      save: async (reading_progress, keepalive) => {
        const detail = await updateProgress(id, { reading_progress }, { keepalive });
        qc.setQueryData(getGetBookQueryKey(id), detail);
        if (left) refreshLists();
      },
      persist: (value) => writeLocalProgress(userId, id, value),
      onStatus: setStatus,
    });
    saverRef.current = saver;
    if (start.fromLocal && start.progress) saver.update(start.progress);

    const flush = () => void saver.flush({ keepalive: true });
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onOnline = () => void saver.flush();
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
      left = true;
      refreshLists();
      void saver.dispose();
    };
  }, [id, userId, qc, start]);

  const save = useCallback((location: ReaderLocation) => {
    saverRef.current?.update({
      percent: location.percent,
      last_position: location.position,
      current_page: location.page,
    });
  }, []);

  return { start: start.progress, status, save };
}

/** 本地时间 `YYYY-MM-DD HH:MM:SS`（KOReader 的标注时间格式） */
function localDatetime(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

/** 标注数据，以及选区 / 高亮旁的工具条状态 */
function useAnnotations(
  bookId: string,
  chapter: string | undefined,
  clearSelection: () => void,
) {
  const qc = useQueryClient();
  const run = useApiAction();
  const toast = useToast();
  const { data } = useListBookAnnotations(bookId);
  const annotations = data?.annotations ?? NO_ANNOTATIONS;
  const [target, setTarget] = useState<AnnotationTarget | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const open = (next: AnnotationTarget | null) => {
    setTarget(next);
    setEditing(false);
  };
  const close = () => {
    if (target && "selection" in target) clearSelection();
    open(null);
  };
  const mutate = async (action: () => Promise<unknown>, errorMessage: string) => {
    setBusy(true);
    const ok = await run(
      async () => {
        await action();
        await qc.invalidateQueries({ queryKey: getListBookAnnotationsQueryKey(bookId) });
      },
      { errorMessage },
    );
    setBusy(false);
    // 失败时保留工具条，避免写好的笔记丢失
    if (ok) close();
  };

  const existing =
    target && "id" in target ? annotations.find((a) => a.id === target.id) : undefined;
  const selection = target && "selection" in target ? target.selection : undefined;
  const text = existing?.text ?? selection?.anchor.text ?? "";
  const box = selection?.box ?? (target && "box" in target ? target.box : undefined);

  const popover = (existing || selection) && box && (
    <AnnotationPopover
      key={existing?.id ?? selection?.anchor.pos0}
      box={box}
      color={existing?.color}
      note={existing?.note}
      editing={editing}
      busy={busy}
      onEdit={setEditing}
      onSave={(value) =>
        void mutate(
          () =>
            existing
              ? updateBookAnnotation(bookId, existing.id, value)
              : createBookAnnotation(bookId, {
                  ...selection!.anchor,
                  ...value,
                  chapter,
                  datetime: localDatetime(),
                }),
          "标注保存失败",
        )
      }
      onCopy={() => {
        // 非 HTTPS 的局域网访问没有 clipboard API
        const copied = navigator.clipboard?.writeText(text) ?? Promise.reject();
        copied.then(
          () => {
            toast.success("已复制");
            close();
          },
          () => toast.error("浏览器不允许复制，请使用系统菜单或 Ctrl+C"),
        );
      }}
      onDelete={
        existing &&
        (() => void mutate(() => deleteBookAnnotation(bookId, existing.id), "标注删除失败"))
      }
    />
  );

  /** 选区消失：只关闭选区工具条，不影响已有标注的 */
  const dropSelection = () => setTarget((t) => (t && "selection" in t ? null : t));

  return { annotations, isOpen: !!popover, editing, open, close, dropSelection, popover };
}

function useFullscreen() {
  const [active, setActive] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const onChange = () => setActive(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  return { active, toggle, supported: !!document.fullscreenEnabled };
}

function Reader({
  book,
  userId,
  onLeave,
}: {
  book: BookDetail;
  userId: string;
  onLeave: () => void;
}) {
  const format = fileFormat(book);
  const isPdf = format === "pdf";
  const run = useApiAction();
  const fullscreen = useFullscreen();
  const { start, status, save } = useProgressSync(book, userId);

  const readerRef = useRef<ReaderHandle>(null);
  const chromeUsedAt = useRef(-Infinity);
  const [settings, setSettings] = useState(loadReaderSettings);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loaded, setLoaded] = useState<number | null>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [location, setLocation] = useState<ReaderLocation | null>(null);
  /** 跳转前的位置，用于「返回原处」 */
  const [jumpedFrom, setJumpedFrom] = useState<ReaderLocation | null>(null);
  const [barsVisible, setBarsVisible] = useState(true);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState | null>(null);
  const [scale, setScale] = useState(1);
  const [footnote, setFootnote] = useState<ReaderFootnote | null>(null);
  const notes = useAnnotations(book.id, location?.label, () =>
    readerRef.current?.clearSelection(),
  );

  useEffect(() => saveReaderSettings(settings), [settings]);
  useEffect(() => {
    const previous = document.title;
    document.title = `${book.title} · Shelfie`;
    return () => {
      document.title = previous;
    };
  }, [book.title]);

  const changeSettings = (patch: Partial<ReaderSettings>) =>
    setSettings((current) => ({ ...current, ...patch }));

  const closePanel = () => {
    if (panel === "search") {
      readerRef.current?.clearSearch();
      // 保留结果列表，重新打开时可继续查看；PDF 的结果随高亮一起清除
      setSearch((s) => (s?.hits ? { ...s, searching: false } : null));
    }
    setPanel(null);
  };
  const togglePanel = (name: PanelName) => {
    const reopen = panel !== name;
    closePanel();
    if (reopen) setPanel(name);
  };
  /** 选中目录 / 搜索结果后：手机上面板盖住正文，需收起 */
  const afterJump = () => {
    if (isNarrow()) setPanel(null);
  };
  const jump = (action: (reader: ReaderHandle) => void) => {
    if (!readerRef.current) return;
    setJumpedFrom((from) => from ?? location);
    action(readerRef.current);
  };

  const handleTap = (zone: TapZone) => {
    if (footnote) setFootnote(null);
    else if (notes.isOpen) {
      // 笔记写到一半时误触正文不应丢失内容
      if (!notes.editing) notes.close();
    } else if (panel) closePanel();
    else if (zone === "center" || settings.flow === "scrolled") setBarsVisible((v) => !v);
    else {
      setBarsVisible(false);
      readerRef.current?.turn(zone);
    }
  };

  const handleLocation = (next: ReaderLocation, moved: boolean) => {
    setLocation(next);
    if (!moved) return;
    // 翻页后浮窗与工具条的位置已失效
    setFootnote(null);
    if (!notes.editing) notes.open(null);
    save(next);
    if (performance.now() - chromeUsedAt.current > CHROME_GRACE_MS) {
      setBarsVisible(false);
      setJumpedFrom(null);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setBarsVisible(true);
      if (panel !== "search") togglePanel("search");
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      if (footnote) setFootnote(null);
      else if (notes.isOpen) notes.close();
      else if (panel) closePanel();
      else setBarsVisible((v) => !v);
      return;
    }
    // 事件可能来自书籍 iframe，不能用 instanceof
    const tag = (e.target as Element | null)?.tagName?.toLowerCase() ?? "";
    if (["input", "textarea", "select"].includes(tag)) return;
    if (e.key === " " && ["button", "a", "summary"].includes(tag)) return;

    const reader = readerRef.current;
    if (!reader) return;
    const line = isPdf || settings.flow === "scrolled" ? LINE_STEP : undefined;
    const screen = isPdf ? window.innerHeight * 0.9 : undefined;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => reader.turn("left"),
      ArrowRight: () => reader.turn("right"),
      ArrowUp: () => reader.prev(line),
      ArrowDown: () => reader.next(line),
      PageUp: () => reader.prev(screen),
      PageDown: () => reader.next(screen),
      " ": () => (e.shiftKey ? reader.prev(screen) : reader.next(screen)),
      f: fullscreen.toggle,
    };
    const action = Object.hasOwn(actions, e.key) ? actions[e.key] : undefined;
    if (!action) return;
    e.preventDefault();
    action();
  };
  const onWindowKeyDown = useEffectEvent(handleKeyDown);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onWindowKeyDown(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const retry = () => {
    setError(null);
    setReady(false);
    setLoaded(null);
    setAttempt((n) => n + 1);
  };

  const theme = READER_THEMES[settings.theme];
  const themeVars = {
    "--reader-bg": theme.background,
    "--reader-ink": theme.color,
    "--reader-accent": theme.link,
    colorScheme: theme.dark ? "dark" : "light",
  } as CSSProperties;

  const supported = isPdf || format === "epub" || format === "mobi";
  const failure = supported ? error : new Error(`暂不支持在线阅读 ${format.toUpperCase()} 格式`);
  const showBars = barsVisible || !!panel || !ready || !!failure;
  const markChromeUsed = () => {
    chromeUsedAt.current = performance.now();
  };
  const viewProps = {
    ref: readerRef,
    bookId: book.id,
    // 重试时从刚才读到的地方继续
    start: location ?? {
      percent: start?.percent,
      position: start?.last_position,
      page: start?.current_page,
    },
    settings,
    annotations: notes.annotations,
    onReady: (entries: TocEntry[]) => {
      setToc(entries);
      setReady(true);
    },
    onLocation: handleLocation,
    onTap: handleTap,
    onKeyDown: handleKeyDown,
    onLoadProgress: setLoaded,
    onError: setError,
    onSearch: setSearch,
    onSelection: (selection: ReaderSelection | null) => {
      // 笔记输入框获得焦点会使选区消失；点开已有标注时选区本就为空
      if (notes.editing) return;
      if (selection) {
        setFootnote(null);
        notes.open({ selection });
      }
      else notes.dropSelection();
    },
    onAnnotationTap: (annotationId: number, box: Box) => {
      if (notes.editing) return;
      setFootnote(null);
      notes.open({ id: annotationId, box });
    },
  };

  return (
    <div className={styles.root} style={themeVars} data-bars={showBars || undefined}>
      {!failure &&
        (isPdf ? (
          <PdfReader
            key={attempt}
            {...viewProps}
            onScaleChange={(value, preset) => {
              setScale(value);
              changeSettings({ pdfScale: preset ?? String(value) });
            }}
          />
        ) : (
          <FoliateReader
            key={attempt}
            {...viewProps}
            format={format as "epub" | "mobi"}
            onFootnote={(next) => {
              if (notes.editing) return;
              notes.open(null);
              setFootnote(next);
            }}
          />
        ))}

      {!ready && !failure && (
        <div className={styles.loading} role="status">
          <p>{loaded === null || loaded >= 1 ? "正在打开…" : `正在加载 ${Math.round(loaded * 100)}%`}</p>
          <progress max={1} value={loaded === null || loaded >= 1 ? undefined : loaded} />
        </div>
      )}
      {!!failure && (
        <div className={styles.message} role="alert">
          <p>{formatApiError(failure, "图书打开失败")}</p>
          <div className={styles.messageActions}>
            {supported && (
              <button type="button" className="btn" onClick={retry}>
                重试
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                void run(() => downloadBookFile(book.id, `${book.title}.${format}`), {
                  errorMessage: "下载失败",
                })
              }
            >
              下载到本地
            </button>
          </div>
        </div>
      )}

      <header
        className={styles.topBar}
        inert={!showBars}
        onPointerDownCapture={markChromeUsed}
        onKeyDownCapture={markChromeUsed}
      >
        <button type="button" className={styles.iconBtn} aria-label="返回" onClick={onLeave}>
          <ReaderIcon name="back" />
        </button>
        <h1 className={styles.title}>{book.title}</h1>
        {status === "error" && (
          <span className={styles.unsynced} title="进度已保存在本机，联网后自动同步">
            未同步
          </span>
        )}
        {(
          [
            ["toc", "目录"],
            ["search", "搜索"],
            ["annotations", "标注"],
            ["settings", "阅读设置"],
          ] as const
        ).map(([name, label]) => (
          <button
            key={name}
            type="button"
            className={styles.iconBtn}
            aria-label={label}
            title={label}
            aria-pressed={panel === name}
            disabled={!ready}
            onClick={() => togglePanel(name)}
          >
            <ReaderIcon name={name} />
          </button>
        ))}
        {fullscreen.supported && (
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={fullscreen.active ? "退出全屏" : "全屏"}
            title={fullscreen.active ? "退出全屏" : "全屏"}
            onClick={fullscreen.toggle}
          >
            <ReaderIcon name={fullscreen.active ? "exitFullscreen" : "fullscreen"} />
          </button>
        )}
      </header>

      {panel && (
        <div onPointerDownCapture={markChromeUsed} onKeyDownCapture={markChromeUsed}>
          {panel === "toc" && (
            <ReaderPanel title="目录" onClose={closePanel}>
              <TocPanel
                toc={toc}
                currentKey={location?.tocKey}
                onSelect={(entry) => {
                  jump((reader) => reader.goToToc(entry));
                  afterJump();
                }}
              />
            </ReaderPanel>
          )}
          {panel === "search" && (
            <ReaderPanel title="搜索" onClose={closePanel}>
              <SearchPanel
                query={query}
                state={search}
                onQueryChange={(value) => {
                  setQuery(value);
                  if (isPdf) setSearch(null);
                }}
                onSubmit={() => {
                  const text = query.trim();
                  if (!text) return;
                  // PDF 再次回车跳到下一处
                  if (isPdf && search?.total) readerRef.current?.stepSearch?.(1);
                  else jump((reader) => reader.search(text));
                }}
                onSelect={(hit) => {
                  jump((reader) => reader.goToHit?.(hit));
                  afterJump();
                }}
                onStep={(direction) => readerRef.current?.stepSearch?.(direction)}
              />
            </ReaderPanel>
          )}
          {panel === "annotations" && (
            <ReaderPanel title={`标注（${notes.annotations.length}）`} onClose={closePanel}>
              <AnnotationsPanel
                annotations={notes.annotations}
                onSelect={(annotation) => {
                  jump((reader) => reader.goToAnnotation(annotation));
                  afterJump();
                }}
              />
            </ReaderPanel>
          )}
          {panel === "settings" && (
            <ReaderPanel title="阅读设置" onClose={closePanel}>
              <SettingsPanel
                settings={settings}
                isPdf={isPdf}
                scale={scale}
                onChange={changeSettings}
                onZoom={(direction) => readerRef.current?.zoom?.(direction)}
              />
            </ReaderPanel>
          )}
        </div>
      )}

      {!failure && notes.popover}
      {!failure && footnote && (
        <FootnotePopover
          footnote={footnote}
          onJump={(href) => {
            setFootnote(null);
            // 露出「返回原处」，且不因随后的位置变化而收起
            markChromeUsed();
            setBarsVisible(true);
            jump((reader) => reader.goToPosition(href));
          }}
        />
      )}

      {ready && location && !failure && (
        <>
          {!isPdf && settings.flow === "paginated" && (
            <div className={styles.pageInfo} aria-hidden="true">
              <span>{location.label}</span>
              <span>
                {location.sectionPages && `本章 ${location.sectionPages} · `}
                {location.percent.toFixed(1)}%
              </span>
            </div>
          )}
          <div className={styles.progressLine} aria-hidden="true">
            <div style={{ width: `${location.percent}%` }} />
          </div>
          <footer
            className={styles.bottomBar}
            inert={!showBars}
            onPointerDownCapture={markChromeUsed}
            onKeyDownCapture={markChromeUsed}
          >
            {jumpedFrom && jumpedFrom.position !== location.position && (
              <button
                type="button"
                className={styles.jumpBack}
                onClick={() => {
                  readerRef.current?.goToPosition(jumpedFrom.position);
                  setJumpedFrom(null);
                }}
              >
                <ReaderIcon name="undo" />
                返回原处（
                {jumpedFrom.page ? `第 ${jumpedFrom.page} 页` : `${jumpedFrom.percent.toFixed(1)}%`}
                ）
              </button>
            )}
            <ProgressControls
              location={location}
              onTurn={(direction) => readerRef.current?.turn(direction)}
              onSeek={(value) => {
                markChromeUsed();
                jump((reader) =>
                  location.pageCount && reader.goToPage
                    ? reader.goToPage(value)
                    : reader.goToPercent(value),
                );
              }}
            />
          </footer>
        </>
      )}
    </div>
  );
}

function ProgressControls({
  location,
  onTurn,
  onSeek,
}: {
  location: ReaderLocation;
  onTurn: (direction: "left" | "right") => void;
  onSeek: (value: number) => void;
}) {
  // 拖动时只更新数字，松手才跳转，避免沿途逐页渲染
  const [dragging, setDragging] = useState<number | null>(null);
  const { pageCount } = location;
  const value = dragging ?? (pageCount ? (location.page ?? 1) : location.percent);
  const text = pageCount ? `${value} / ${pageCount} 页` : `${value.toFixed(1)}%`;
  const commit = () => {
    if (dragging !== null) onSeek(dragging);
    setDragging(null);
  };

  return (
    <div className={styles.progressRow}>
      <button
        type="button"
        className={styles.iconBtn}
        aria-label="向左翻页"
        onClick={() => onTurn("left")}
      >
        <ReaderIcon name="prev" />
      </button>
      <input
        type="range"
        aria-label="阅读进度"
        aria-valuetext={text}
        min={pageCount ? 1 : 0}
        max={pageCount ?? 100}
        step={pageCount ? 1 : 0.1}
        value={value}
        onChange={(e) => setDragging(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <output className={styles.progressText}>{text}</output>
      <button
        type="button"
        className={styles.iconBtn}
        aria-label="向右翻页"
        onClick={() => onTurn("right")}
      >
        <ReaderIcon name="next" />
      </button>
    </div>
  );
}
