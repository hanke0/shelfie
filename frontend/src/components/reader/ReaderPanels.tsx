import { useEffect, useRef, type ReactNode } from "react";
import type { BookAnnotationDto } from "@/api/generated/models";
import { annotationColor } from "@/components/BookAnnotations";
import {
  READER_FONTS,
  READER_THEMES,
  SETTING_RANGES,
  type ReaderFont,
  type ReaderSettings,
  type ReaderTheme,
} from "@/lib/reader/settings";
import { ReaderIcon } from "./ReaderIcon";
import type { SearchHit, SearchState, TocEntry } from "./types";
import styles from "./Reader.module.css";

export function ReaderPanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <section className={styles.panel} role="dialog" aria-label={title}>
      <header className={styles.panelHeader}>
        <h2>{title}</h2>
        <button type="button" className={styles.iconBtn} aria-label="关闭" onClick={onClose}>
          <ReaderIcon name="close" />
        </button>
      </header>
      {children}
    </section>
  );
}

export function TocPanel({
  toc,
  currentKey,
  onSelect,
}: {
  toc: TocEntry[];
  currentKey?: string;
  onSelect: (entry: TocEntry) => void;
}) {
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => currentRef.current?.scrollIntoView?.({ block: "center" }), []);

  if (!toc.length) return <p className={styles.empty}>本书没有目录</p>;
  return (
    <ul className={styles.list}>
      {toc.map((entry) => {
        const current = entry.key === currentKey;
        return (
          <li key={entry.key}>
            <button
              type="button"
              ref={current ? currentRef : undefined}
              className={styles.tocItem}
              style={{ paddingLeft: `${1 + entry.depth * 1.1}rem` }}
              aria-current={current || undefined}
              disabled={!entry.target}
              onClick={() => onSelect(entry)}
            >
              {entry.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function AnnotationsPanel({
  annotations,
  onSelect,
}: {
  annotations: BookAnnotationDto[];
  onSelect: (annotation: BookAnnotationDto) => void;
}) {
  if (!annotations.length) {
    return <p className={styles.empty}>还没有标注。选中正文中的文字即可高亮或写笔记。</p>;
  }
  return (
    <ul className={styles.list}>
      {annotations.map((a) => (
        <li key={a.id}>
          <button type="button" className={styles.hit} onClick={() => onSelect(a)}>
            <span
              className={styles.annotationText}
              style={{ borderLeftColor: annotationColor(a.color) }}
            >
              {a.text || "（无原文）"}
            </span>
            {a.note && <span className={styles.annotationNote}>{a.note}</span>}
            {(a.chapter || a.pageno) && (
              <span className={styles.annotationMeta}>
                {a.chapter || `第 ${a.pageno} 页`}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SearchPanel({
  query,
  state,
  onQueryChange,
  onSubmit,
  onSelect,
  onStep,
}: {
  query: string;
  state: SearchState | null;
  onQueryChange: (query: string) => void;
  onSubmit: () => void;
  onSelect: (hit: SearchHit) => void;
  onStep: (direction: 1 | -1) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.select(), []);

  const summary = !state
    ? "输入关键词后按回车"
    : state.total
      ? `${state.current ? `第 ${state.current} 处，` : ""}共 ${state.total} 处${
          state.truncated ? "（仅显示前面的结果）" : state.searching ? "，搜索中…" : ""
        }`
      : state.searching
        ? "搜索中…"
        : "没有找到匹配的内容";

  return (
    <>
      <form
        className={styles.searchForm}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <input
          ref={inputRef}
          type="search"
          aria-label="搜索书中内容"
          placeholder="搜索书中内容"
          enterKeyHint="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        {!state?.hits && (
          <>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="上一处"
              disabled={!state?.total}
              onClick={() => onStep(-1)}
            >
              <ReaderIcon name="up" />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="下一处"
              disabled={!state?.total}
              onClick={() => onStep(1)}
            >
              <ReaderIcon name="down" />
            </button>
          </>
        )}
      </form>
      <p className={styles.searchSummary} role="status">
        {summary}
      </p>
      {!!state?.hits?.length && (
        <ul className={styles.list}>
          {state.hits.map((hit) => (
            <li key={hit.key}>
              <button type="button" className={styles.hit} onClick={() => onSelect(hit)}>
                {hit.before}
                <mark>{hit.match}</mark>
                {hit.after}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Options<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className={styles.settingRow}>
      <span>{label}</span>
      <div className={styles.segmented} role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Stepper({
  label,
  display,
  onStep,
  canDecrease = true,
  canIncrease = true,
}: {
  label: string;
  display: string;
  onStep: (direction: 1 | -1) => void;
  canDecrease?: boolean;
  canIncrease?: boolean;
}) {
  return (
    <div className={styles.settingRow}>
      <span>{label}</span>
      <div className={styles.stepper} role="group" aria-label={label}>
        <button
          type="button"
          aria-label={`减小${label}`}
          disabled={!canDecrease}
          onClick={() => onStep(-1)}
        >
          −
        </button>
        <output>{display}</output>
        <button
          type="button"
          aria-label={`增大${label}`}
          disabled={!canIncrease}
          onClick={() => onStep(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}

const THEMES = Object.entries(READER_THEMES) as [
  ReaderTheme,
  (typeof READER_THEMES)[ReaderTheme],
][];
const FONTS = (Object.keys(READER_FONTS) as ReaderFont[]).map((value) => ({
  value,
  label: READER_FONTS[value].label,
}));

export function SettingsPanel({
  settings,
  isPdf,
  scale,
  onChange,
  onZoom,
}: {
  settings: ReaderSettings;
  isPdf: boolean;
  scale: number;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onZoom: (direction: 1 | -1) => void;
}) {
  const numeric = (
    key: keyof typeof SETTING_RANGES,
    label: string,
    format: (value: number) => string,
  ) => {
    const { min, max, step } = SETTING_RANGES[key];
    const value = settings[key];
    return (
      <Stepper
        label={label}
        display={format(value)}
        canDecrease={value > min}
        canIncrease={value < max}
        onStep={(direction) =>
          onChange({
            // 消除 0.1 累加的浮点误差
            [key]: Math.round(Math.min(max, Math.max(min, value + direction * step)) * 10) / 10,
          })
        }
      />
    );
  };

  return (
    <div className={styles.settings}>
      <div className={styles.themes} role="group" aria-label="主题">
        {THEMES.map(([value, theme]) => (
          <button
            key={value}
            type="button"
            aria-pressed={settings.theme === value}
            style={{ background: theme.background, color: theme.color }}
            onClick={() => onChange({ theme: value })}
          >
            {theme.label}
          </button>
        ))}
      </div>
      {isPdf ? (
        <>
          <Stepper label="缩放" display={`${Math.round(scale * 100)}%`} onStep={onZoom} />
          <Options
            label="适应"
            value={settings.pdfScale}
            options={[
              { value: "auto", label: "自动" },
              { value: "page-width", label: "页宽" },
              { value: "page-fit", label: "整页" },
            ]}
            onChange={(pdfScale) => onChange({ pdfScale })}
          />
        </>
      ) : (
        <>
          <Options
            label="翻页"
            value={settings.flow}
            options={[
              { value: "paginated", label: "分页" },
              { value: "scrolled", label: "滚动" },
            ]}
            onChange={(flow) => onChange({ flow })}
          />
          <Options
            label="字体"
            value={settings.font}
            options={FONTS}
            onChange={(font) => onChange({ font })}
          />
          {numeric("fontSize", "字号", String)}
          {numeric("lineHeight", "行距", (v) => v.toFixed(1))}
          {numeric("columnWidth", "栏宽", String)}
        </>
      )}
    </div>
  );
}
