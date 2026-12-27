import type { Ref } from "react";
import type { ReaderSettings } from "@/lib/reader/settings";

export interface ReaderLocation {
  /** 0–100 */
  percent: number;
  /** 可用于精确恢复的位置：EPUB/MOBI 为 CFI，PDF 为 `page:页码@页内偏移` */
  position: string;
  page?: number;
  pageCount?: number;
  /** 当前章节名 */
  label?: string;
  tocKey?: string;
  /** 本章页码，如 `3 / 12` */
  sectionPages?: string;
}

export interface ReaderStart {
  percent?: number | null;
  position?: string | null;
  page?: number | null;
}

export interface TocEntry {
  key: string;
  label: string;
  depth: number;
  target: unknown;
}

export interface SearchHit {
  key: string;
  before: string;
  match: string;
  after: string;
}

export interface SearchState {
  searching: boolean;
  total: number;
  /** 逐条结果；PDF 无列表，用 `current` 配合上一处/下一处 */
  hits?: SearchHit[];
  current?: number;
  truncated?: boolean;
}

export type TapZone = "left" | "center" | "right";

export interface ReaderHandle {
  /** `distance`（px）仅在滚动排版时生效，缺省为一屏 / 一页 */
  next(distance?: number): void;
  prev(distance?: number): void;
  /** 按视觉方向翻页，兼容从右往左的书 */
  turn(direction: "left" | "right"): void;
  goToToc(entry: TocEntry): void;
  goToPercent(percent: number): void;
  /** 回到 `ReaderLocation.position` 所指位置 */
  goToPosition(position: string): void;
  search(query: string): void;
  clearSearch(): void;
  goToHit?(hit: SearchHit): void;
  stepSearch?(direction: 1 | -1): void;
  goToPage?(page: number): void;
  zoom?(direction: 1 | -1): void;
}

export interface ReaderViewProps {
  ref: Ref<ReaderHandle>;
  bookId: string;
  start: ReaderStart;
  settings: ReaderSettings;
  onReady: (toc: TocEntry[]) => void;
  /** `moved` 为 false 表示只是打开或重新排版，不应视为新的阅读进度 */
  onLocation: (location: ReaderLocation, moved: boolean) => void;
  onTap: (zone: TapZone) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onLoadProgress: (fraction: number) => void;
  onError: (error: unknown) => void;
  onSearch: (state: SearchState) => void;
}
