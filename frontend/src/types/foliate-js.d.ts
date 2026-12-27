/** foliate-js 无类型声明，此处仅描述本项目用到的部分 */
interface FoliateTocItem {
  id?: number;
  label?: string;
  href?: string;
  subitems?: FoliateTocItem[] | null;
}

interface FoliateSection {
  id?: unknown;
  linear?: string;
  load?: () => Promise<string | null> | string | null;
  unload?: () => void;
  createDocument?: () => Promise<Document> | Document;
}

interface FoliateTarget {
  index: number;
  anchor: (doc: Document) => Element | Range | number | null;
}

interface FoliateBook {
  sections: FoliateSection[];
  toc?: FoliateTocItem[] | null;
  dir?: string;
  resolveHref(href: string): FoliateTarget | null | undefined | Promise<FoliateTarget | undefined>;
  destroy?: () => void;
}

interface FoliateRelocateDetail {
  reason?: string | null;
}

interface FoliateRenderer extends HTMLElement {
  setStyles?: (css: string) => void;
  readonly page?: number;
  readonly pages?: number;
  readonly end?: number;
  readonly viewSize?: number;
  goTo(target: { index: number; anchor?: (doc: Document) => Range | number }): Promise<void>;
  getContents(): { doc: Document; index?: number }[];
}

interface FoliateLocation {
  fraction?: number;
  section?: { current: number; total: number };
  tocItem?: FoliateTocItem | null;
  cfi: string;
}

interface FoliateView extends HTMLElement {
  book: FoliateBook;
  renderer: FoliateRenderer;
  isFixedLayout: boolean;
  lastLocation: FoliateLocation | null;
  open(book: FoliateBook): Promise<void>;
  close(): void;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  getCFI(index: number, range: Range): string;
  addAnnotation(annotation: { value: string; color?: string; drawer?: string }): Promise<unknown>;
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
}

declare module "foliate-js/view.js" {
  export const View: new () => FoliateView;
}

declare module "foliate-js/overlayer.js" {
  export class Overlayer {
    static highlight(rects: DOMRectList, options?: { color?: string }): SVGElement;
    static underline(rects: DOMRectList, options?: { color?: string }): SVGElement;
    static strikethrough(rects: DOMRectList, options?: { color?: string }): SVGElement;
  }
}

declare module "foliate-js/epub.js" {
  export class EPUB {
    constructor(options: {
      loadText: (name: string) => Promise<string> | null;
      loadBlob: (name: string, type?: string) => Promise<Blob> | null;
      getSize: (name: string) => number;
      sha1: (text: string) => Promise<Uint8Array> | Uint8Array;
    });
    init(): Promise<FoliateBook>;
  }
}

declare module "foliate-js/mobi.js" {
  export function isMOBI(file: Blob): Promise<boolean>;
  export class MOBI {
    constructor(options: { unzlib: (data: Uint8Array) => Uint8Array });
    open(file: Blob): Promise<FoliateBook>;
  }
}

declare module "foliate-js/vendor/fflate.js" {
  export function unzlibSync(data: Uint8Array): Uint8Array;
}

declare module "foliate-js/vendor/zip.js" {
  interface ZipEntry {
    filename: string;
    uncompressedSize: number;
    getData<T>(writer: { readonly __result?: T }): Promise<T>;
  }
  export function configure(options: { useWebWorkers: boolean }): void;
  export class BlobReader {
    constructor(blob: Blob);
  }
  export class TextWriter {
    readonly __result?: string;
  }
  export class BlobWriter {
    readonly __result?: Blob;
    constructor(type?: string);
  }
  export class ZipReader {
    constructor(reader: BlobReader);
    getEntries(): Promise<ZipEntry[]>;
  }
}
