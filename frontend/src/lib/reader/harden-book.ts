/**
 * 书籍内容通过同源 blob: iframe 渲染，且 WebKit 限制使 iframe 必须带 `allow-scripts`，
 * 沙箱起不到隔离作用。图书可能来自任何人，若其中脚本得以执行便能读取本站登录令牌，
 * 因此渲染前对每个章节：注入禁止脚本与外部请求的 CSP，并清除脚本、事件属性与危险链接。
 */
const BOOK_CSP = [
  "default-src 'none'",
  "img-src blob: data:",
  "media-src blob: data:",
  "font-src blob: data:",
  "style-src blob: data: 'unsafe-inline'",
].join("; ");

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const URL_ATTRIBUTES = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "from",
  "to",
  "values",
]);

function isDangerousUrl(value: string): boolean {
  // 浏览器解析 URL 时会忽略空白与控制字符
  // eslint-disable-next-line no-control-regex
  const url = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  return /(^|;)(javascript|vbscript|data:text\/html|data:application\/xhtml)/.test(url);
}

/** 就地处理；不增删 body 内的元素，保证 CFI 定位不受影响 */
export function hardenDocument(doc: Document): void {
  for (const el of doc.querySelectorAll("*")) {
    const tag = el.localName.toLowerCase();
    if (tag === "script") {
      el.textContent = "";
      el.setAttribute("type", "text/plain");
      for (const name of ["src", "href", "xlink:href"]) el.removeAttribute(name);
    } else if (tag === "meta") {
      el.removeAttribute("http-equiv");
    } else if (tag === "base") {
      el.removeAttribute("href");
    }
    for (const { name, value } of Array.from(el.attributes)) {
      const lower = name.toLowerCase();
      if (lower.startsWith("on") || (URL_ATTRIBUTES.has(lower) && isDangerousUrl(value))) {
        el.removeAttribute(name);
      }
    }
  }

  const root = doc.documentElement;
  if (root?.localName.toLowerCase() !== "html") return;
  let head = doc.head;
  if (!head) {
    head = doc.createElementNS(XHTML_NS, "head") as HTMLHeadElement;
    root.prepend(head);
  }
  const meta = doc.createElementNS(XHTML_NS, "meta");
  meta.setAttribute("http-equiv", "Content-Security-Policy");
  meta.setAttribute("content", BOOK_CSP);
  head.prepend(meta);
}

export function hardenMarkup(markup: string, contentType: string): string {
  const isHtml = contentType === "text/html";
  const doc = new DOMParser().parseFromString(
    markup,
    isHtml ? "text/html" : (contentType as DOMParserSupportedType),
  );
  hardenDocument(doc);
  if (!isHtml) return new XMLSerializer().serializeToString(doc);
  const doctype = doc.compatMode === "CSS1Compat" ? "<!DOCTYPE html>" : "";
  return doctype + doc.documentElement.outerHTML;
}

async function hardenedUrl(source: string): Promise<string> {
  const blob = await (await fetch(source)).blob();
  const declared = blob.type.split(";")[0].trim().toLowerCase();
  const type = ["application/xhtml+xml", "image/svg+xml"].includes(declared)
    ? declared
    : "text/html";
  const markup = hardenMarkup(await blob.text(), type);
  // 显式声明编码：原书可能带有与实际不符的 <meta charset="gbk">
  return URL.createObjectURL(new Blob([markup], { type: `${type};charset=utf-8` }));
}

/** 替换各章节的加载函数，使渲染与搜索拿到的都是加固后的内容 */
export function hardenBook(book: FoliateBook): FoliateBook {
  const urls = new Map<FoliateSection, Promise<string | null>>();
  const release = (section: FoliateSection) => {
    void urls.get(section)?.then((url) => url && URL.revokeObjectURL(url), () => {});
    urls.delete(section);
  };

  for (const section of book.sections) {
    const { load, unload, createDocument } = section;
    if (load) {
      section.load = () => {
        const cached = urls.get(section);
        if (cached) return cached;
        const pending = Promise.resolve(load()).then((url) => (url ? hardenedUrl(url) : null));
        urls.set(section, pending);
        pending.catch(() => urls.delete(section));
        return pending;
      };
      section.unload = () => {
        release(section);
        unload?.();
      };
    }
    if (createDocument) {
      section.createDocument = async () => {
        const doc = await createDocument();
        hardenDocument(doc);
        return doc;
      };
    }
  }

  const destroy = book.destroy?.bind(book);
  book.destroy = () => {
    for (const section of [...urls.keys()]) release(section);
    destroy?.();
  };
  return book;
}
