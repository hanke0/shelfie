export const READER_THEMES = {
  light: { label: "明亮", background: "#ffffff", color: "#1f1a14", link: "#a3492c", dark: false },
  paper: { label: "纸张", background: "#f6efdf", color: "#3b3024", link: "#a3492c", dark: false },
  green: { label: "护眼", background: "#dcebd8", color: "#26352a", link: "#2f6b45", dark: false },
  dark: { label: "夜间", background: "#1a1917", color: "#c4beb4", link: "#e09a78", dark: true },
} as const;

export const READER_FONTS = {
  original: { label: "原书", stack: "" },
  serif: {
    label: "宋体",
    stack: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", STSong, SimSun, serif',
  },
  sans: {
    label: "黑体",
    stack: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif',
  },
  kai: { label: "楷体", stack: '"Kaiti SC", STKaiti, KaiTi, serif' },
} as const;

export type ReaderTheme = keyof typeof READER_THEMES;
export type ReaderFont = keyof typeof READER_FONTS;
export type ReaderFlow = "paginated" | "scrolled";

export interface ReaderSettings {
  theme: ReaderTheme;
  font: ReaderFont;
  /** px */
  fontSize: number;
  lineHeight: number;
  /** 单栏最大宽度，px */
  columnWidth: number;
  flow: ReaderFlow;
  /** pdf.js 缩放值：`auto`（页宽，但不超过 125%）/ `page-width` / `page-fit` 或数字字符串 */
  pdfScale: string;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: "paper",
  font: "original",
  fontSize: 18,
  lineHeight: 1.8,
  columnWidth: 720,
  flow: "paginated",
  pdfScale: "auto",
};

export const SETTING_RANGES = {
  fontSize: { min: 12, max: 36, step: 1 },
  lineHeight: { min: 1.2, max: 2.6, step: 0.1 },
  columnWidth: { min: 480, max: 1080, step: 60 },
} as const;

const STORAGE_KEY = "shelfie_reader_settings";

function clamp(value: unknown, key: keyof typeof SETTING_RANGES): number {
  const { min, max } = SETTING_RANGES[key];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : DEFAULT_READER_SETTINGS[key];
}

/** localStorage 内容可能来自旧版本或被改动，逐项校验 */
export function normalizeSettings(raw: unknown): ReaderSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<ReaderSettings>;
  const defaults = DEFAULT_READER_SETTINGS;
  return {
    theme: s.theme && Object.hasOwn(READER_THEMES, s.theme) ? s.theme : defaults.theme,
    font: s.font && Object.hasOwn(READER_FONTS, s.font) ? s.font : defaults.font,
    fontSize: clamp(s.fontSize, "fontSize"),
    lineHeight: clamp(s.lineHeight, "lineHeight"),
    columnWidth: clamp(s.columnWidth, "columnWidth"),
    flow: s.flow === "scrolled" ? "scrolled" : "paginated",
    pdfScale:
      ["page-width", "page-fit"].includes(s.pdfScale!) || Number(s.pdfScale) > 0
        ? String(s.pdfScale)
        : defaults.pdfScale,
  };
}

export function loadReaderSettings(): ReaderSettings {
  try {
    return normalizeSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function saveReaderSettings(settings: ReaderSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* 存储已满或被禁用时仅本次生效 */
  }
}

/** 注入到书籍章节内的样式 */
export function bookStyles(settings: ReaderSettings): string {
  const theme = READER_THEMES[settings.theme];
  const { stack } = READER_FONTS[settings.font];
  const code = "pre, pre *, code, code *, kbd, samp, svg, svg *, math, math *";
  return `
    html {
      color-scheme: ${theme.dark ? "dark" : "light"};
      font-size: ${settings.fontSize}px !important;
      background: ${theme.background} !important;
      color: ${theme.color} !important;
    }
    body {
      font-size: 1rem !important;
      background: transparent !important;
      color: inherit !important;
    }
    ${
      settings.theme === "light"
        ? ""
        : `body *:not(svg, svg *, img) {
      color: inherit !important;
      background-color: transparent !important;
    }
    body a:any-link, body a:any-link * { color: ${theme.link} !important; }`
    }
    p, li, dd, dt, blockquote {
      line-height: ${settings.lineHeight} !important;
      overflow-wrap: anywhere;
    }
    pre { white-space: pre-wrap !important; overflow-wrap: anywhere; }
    ::selection { background: color-mix(in srgb, ${theme.link} 30%, transparent); }
    ${stack ? `body, body *:not(${code}) { font-family: ${stack} !important; }` : ""}
  `;
}
