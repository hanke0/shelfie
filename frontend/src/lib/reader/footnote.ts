const INLINE = "a, span, sup, sub, em, strong, i, b, small, big, font";
const BLOCK = "p, div, li, dt, dd, aside, section, blockquote, tr";
const HEADING = "h1, h2, h3, h4, h5, h6";
/** 如「注」「[注1]」「〔12〕」「*」「①」 */
const NOTE_LABEL =
  /^[[(（【〔［]?(?:[注註][释釋]?[\d①-⑳]{0,3}|\d{1,3}|[*＊†‡※①-⑳]+)[\])）】〕］]?$/;
/** 图片形式的「注」通常与文字等高，更大的多为插图 */
const MAX_ICON_HEIGHT = 40;

function semantics(el: Element): string[] {
  const type =
    el.getAttributeNS("http://www.idpf.org/2007/ops", "type") ?? el.getAttribute("epub:type");
  return `${type ?? ""} ${el.getAttribute("role") ?? ""}`.split(/\s+/);
}

function isBacklink(a: Element): boolean {
  return semantics(a).some((s) => s === "backlink" || s === "doc-backlink");
}

function isSuperscript(a: Element): boolean {
  if (a.closest("sup") || a.querySelector("sup")) return true;
  const view = a.ownerDocument.defaultView;
  return [a, ...a.children].some((el) =>
    ["super", "top", "text-top"].includes(view?.getComputedStyle(el).verticalAlign ?? ""),
  );
}

/** 位于行首的多半是注释条目自身的编号，点击应返回正文 */
function startsLine(a: Element): boolean {
  let block = a.parentElement;
  while (block?.parentElement && block.matches(INLINE)) block = block.parentElement;
  if (!block) return true;
  const range = a.ownerDocument.createRange();
  range.selectNodeContents(block);
  for (const br of block.querySelectorAll("br")) {
    if (br.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) range.setStartAfter(br);
  }
  range.setEndBefore(a);
  return !range.toString().trim();
}

/** 正文中指向注释的链接；注释里返回正文的链接与普通跳转不算 */
export function isNoteLink(a: Element): boolean {
  if (isBacklink(a)) return false;
  if (semantics(a).some((s) => s === "noteref" || s === "doc-noteref")) return true;
  if (startsLine(a)) return false;
  if (/footnote|noteref/i.test(a.getAttribute("class") ?? "")) return true;
  const label = (a.textContent ?? "").replace(/\s+/g, "");
  if (!label) {
    const image = a.querySelector("img, svg");
    return !!image && image.getBoundingClientRect().height <= MAX_ICON_HEIGHT;
  }
  // 不带括号的数字也可能是索引里的页码
  if (/^\d+$/.test(label)) return isSuperscript(a);
  return NOTE_LABEL.test(label) || isSuperscript(a);
}

function plainText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("script, style")) node.remove();
  for (const a of copy.querySelectorAll("a")) {
    if (isBacklink(a) || /^[↩↑^\uFE0E\uFE0F\s]+$/.test(a.textContent ?? "")) a.remove();
  }
  // 源码中的换行只是排版，段落与 <br> 才是真正的换行
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    node.data = node.data.replace(/\s+/g, " ");
  }
  for (const node of copy.querySelectorAll(`br, ${BLOCK}`)) node.after("\n");
  return (copy.textContent ?? "").replace(/ *\n\s*/g, "\n").trim();
}

/** 链接目标往往只是注释开头的空锚点或编号，需找到承载整条注释的块 */
function noteBlock(target: Element): Element | null {
  let el = target;
  while (el.matches(INLINE)) {
    const next = el.nextElementSibling;
    if (!el.textContent?.trim() && next?.matches(BLOCK)) return next;
    if (!el.parentElement) return null;
    el = el.parentElement;
  }
  if (el.localName === "body" || el.matches(HEADING)) return null;
  return el.textContent?.trim() ? el : el.nextElementSibling;
}

/** 链接目标处注释的纯文本；目标不像注释时返回 null */
async function readTarget(book: FoliateBook, href: string): Promise<string | null> {
  const resolved = await book.resolveHref(href);
  const doc = await book.sections[resolved?.index ?? -1]?.createDocument?.();
  const target = doc && resolved?.anchor(doc);
  if (!(target instanceof Element)) return null;
  const block = noteBlock(target);
  return (block && plainText(block)) || null;
}

/**
 * 注释的纯文本，取不到时返回 null。部分书把全文写在「注」图片的属性里，链接目标可能并不存在，
 * 此时结果不带 `href`。`alt` 可能只是「注」之类的占位文字，故排在链接目标之后。
 */
export async function readNote(
  book: FoliateBook,
  a: Element,
  href: string,
): Promise<{ text: string; href?: string } | null> {
  const image = a.querySelector("img");
  const full = image?.getAttribute("zy-footnote")?.trim();
  if (full) return { text: full };
  const text = await readTarget(book, href).catch((e) => console.warn(e));
  if (text) return { text, href };
  const alt = image?.getAttribute("alt")?.trim();
  const isNote = alt && !NOTE_LABEL.test(alt) && /footnote|noteref/i.test(image?.className ?? "");
  return isNote ? { text: alt } : null;
}
