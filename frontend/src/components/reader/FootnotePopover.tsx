import { useRef } from "react";
import type { ReaderFootnote } from "./types";
import { usePopoverPosition } from "./usePopoverPosition";
import styles from "./Reader.module.css";

export function FootnotePopover({
  footnote,
  onJump,
}: {
  footnote: ReaderFootnote;
  onJump: (href: string) => void;
}) {
  const { box, text, href } = footnote;
  const ref = useRef<HTMLDivElement>(null);
  usePopoverPosition(ref, box, text);

  return (
    <div ref={ref} className={styles.popover} role="dialog" aria-label="注释">
      <p key={text} className={styles.footnoteText}>
        {text}
      </p>
      {href && (
        <button type="button" className={styles.footnoteJump} onClick={() => onJump(href)}>
          跳转到注释
        </button>
      )}
    </div>
  );
}
