import { useLayoutEffect, useRef, useState } from "react";
import { annotationColor } from "@/components/BookAnnotations";
import type { Box } from "@/lib/reader/pdf-highlight";
import { ReaderIcon } from "./ReaderIcon";
import styles from "./Reader.module.css";

/** 取 KOReader 支持的颜色名，同步后显示一致 */
const COLORS = [
  ["yellow", "黄色"],
  ["green", "绿色"],
  ["blue", "蓝色"],
  ["red", "红色"],
  ["purple", "紫色"],
] as const;
const GAP = 12;
const EDGE = 8;

export function AnnotationPopover({
  box,
  color,
  note,
  editing,
  busy,
  onEdit,
  onSave,
  onCopy,
  onDelete,
}: {
  box: Box;
  /** 新选区尚无颜色 */
  color?: string | null;
  note?: string | null;
  editing: boolean;
  busy: boolean;
  onEdit: (editing: boolean) => void;
  onSave: (value: { color: string; note: string | null }) => void;
  onCopy: () => void;
  onDelete?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(note ?? "");

  // 优先放在选区下方：手机系统自带的选字菜单通常在上方
  useLayoutEffect(() => {
    const el = ref.current!;
    const { offsetWidth: width, offsetHeight: height } = el;
    const below = box.bottom + GAP;
    const above = box.top - GAP - height;
    const top = below + height <= window.innerHeight - EDGE || above < EDGE ? below : above;
    const left = (box.left + box.right) / 2 - width / 2;
    el.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE))}px`;
    el.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE))}px`;
  }, [box, editing]);

  return (
    <div ref={ref} className={styles.popover} role="dialog" aria-label="标注">
      {editing ? (
        <form
          className={styles.noteForm}
          onSubmit={(e) => {
            e.preventDefault();
            onSave({ color: color ?? "yellow", note: draft.trim() || null });
          }}
        >
          <textarea
            autoFocus
            rows={4}
            maxLength={10000}
            aria-label="笔记"
            placeholder="写下你的想法…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className={styles.noteActions}>
            <button type="button" className="btn btn-ghost" onClick={() => onEdit(false)}>
              取消
            </button>
            <button type="submit" className="btn" disabled={busy}>
              保存
            </button>
          </div>
        </form>
      ) : (
        <>
          {/* 阻止默认行为，点按钮时不丢失选区 */}
          <div className={styles.popoverRow} onMouseDown={(e) => e.preventDefault()}>
            {COLORS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={styles.swatch}
                style={{ background: annotationColor(value) }}
                aria-label={label}
                title={label}
                aria-pressed={color === value}
                disabled={busy}
                onClick={() => onSave({ color: value, note: note ?? null })}
              />
            ))}
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="写笔记"
              title="写笔记"
              onClick={() => onEdit(true)}
            >
              <ReaderIcon name="note" />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="复制"
              title="复制"
              onClick={onCopy}
            >
              <ReaderIcon name="copy" />
            </button>
            {onDelete && (
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="删除标注"
                title="删除标注"
                disabled={busy}
                onClick={onDelete}
              >
                <ReaderIcon name="trash" />
              </button>
            )}
          </div>
          {note && <p className={styles.popoverNote}>{note}</p>}
        </>
      )}
    </div>
  );
}
