import { findInDocument } from "./search";

/**
 * KOReader（crengine）XPointer 与 DOM Range 互转，规则取自 crengine 源码：
 * - `DocFragment[N]` 为 spine 第 N 项（从 1 开始）；`tag[i]` 按同名兄弟计数，省略时为第一个
 * - `text()[i].n`：文本节点内连续空白折叠为一个，`n` 按 Unicode 码点计
 * - 块级元素开头的纯空白文本节点不入 DOM，不参与计数
 */
export interface XPointerRange {
  pos0: string;
  pos1: string;
}

const INLINE =
  /^(a|abbr|acronym|b|bdi|bdo|big|cite|code|del|dfn|em|font|i|ins|kbd|label|mark|q|rb|rt|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var)$/i;
const SPACE = /[ \t\r\n]/;

const isPre = (node: Node) => !!node.parentElement?.closest("pre");
const isBlank = (text: string) => !/[^ \t\r\n]/.test(text);

/** crengine 会保留的直接文本子节点；相邻文本节点视为同一个，元素与注释会将其隔开 */
function textRuns(parent: Element): Text[][] {
  const runs: Text[][] = [];
  let previous: Node | null = null;
  for (const child of parent.childNodes) {
    if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
      const text = child as Text;
      if (!text.data) continue;
      if (previous && runs.length && runs[runs.length - 1].includes(previous as Text)) {
        runs[runs.length - 1].push(text);
      } else runs.push([text]);
    }
    previous = child;
  }
  const [first] = runs;
  const leading =
    first &&
    !Array.from(parent.children).some(
      (el) => el.compareDocumentPosition(first[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  if (
    leading &&
    !INLINE.test(parent.localName) &&
    !parent.closest("pre") &&
    first.every((t) => isBlank(t.data))
  ) {
    runs.shift();
  }
  return runs;
}

/** 逐码点遍历折叠后的文本；`visit` 返回 true 时停止 */
function walkCollapsed(
  text: string,
  pre: boolean,
  visit: (rawIndex: number, collapsedIndex: number) => boolean,
): number {
  let collapsed = 0;
  let inSpace = false;
  for (let i = 0; i < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    const space = !pre && SPACE.test(char);
    if (!(space && inSpace)) {
      if (visit(i, collapsed)) return collapsed;
      collapsed++;
    }
    inSpace = space;
    i += char.length;
  }
  return collapsed;
}

const runText = (run: Text[]) => run.map((t) => t.data).join("");

function elementPath(element: Element, body: Element): string {
  let path = "";
  for (let el = element; el !== body; el = el.parentElement!) {
    const same = Array.from(el.parentElement!.children).filter((s) => s.localName === el.localName);
    const index = same.length > 1 ? `[${same.indexOf(el) + 1}]` : "";
    path = `/${el.localName}${index}${path}`;
  }
  return path;
}

function textPointer(node: Text, offset: number, sectionIndex: number): string | null {
  const parent = node.parentElement;
  const body = node.ownerDocument.body;
  if (!parent || !body?.contains(parent)) return null;
  const runs = textRuns(parent);
  const runIndex = runs.findIndex((run) => run.includes(node));
  if (runIndex < 0) return null;
  const run = runs[runIndex];
  const raw =
    run.slice(0, run.indexOf(node)).reduce((sum, t) => sum + t.data.length, 0) + offset;
  const collapsed = walkCollapsed(runText(run), isPre(node), (i) => i >= raw);
  const index = runs.length > 1 ? `[${runIndex + 1}]` : "";
  return `/body/DocFragment[${sectionIndex + 1}]/body${elementPath(parent, body)}/text()${index}.${collapsed}`;
}

/** 选区内首尾两个有可见文字的位置；选区边界可能落在元素上 */
function textBounds(range: Range): { start: [Text, number]; end: [Text, number] } | null {
  const root = range.commonAncestorContainer;
  const nodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root as Text);
  else {
    const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (range.intersectsNode(walker.currentNode)) nodes.push(walker.currentNode as Text);
    }
  }
  const spans = nodes
    .map((node) => ({
      node,
      from: node === range.startContainer ? range.startOffset : 0,
      to: node === range.endContainer ? range.endOffset : node.data.length,
    }))
    .filter(({ node, from, to }) => !isBlank(node.data.slice(from, to)));
  if (!spans.length) return null;
  const first = spans[0];
  const last = spans[spans.length - 1];
  return { start: [first.node, first.from], end: [last.node, last.to] };
}

export function rangeToXPointers(range: Range, sectionIndex: number): XPointerRange | null {
  const bounds = textBounds(range);
  if (!bounds) return null;
  const pos0 = textPointer(...bounds.start, sectionIndex);
  const pos1 = textPointer(...bounds.end, sectionIndex);
  return pos0 && pos1 ? { pos0, pos1 } : null;
}

/** 所在章节（从 0 开始）；单章书籍的 `DocFragment` 可省略序号 */
export function xpointerSection(pos: string): number | null {
  const match = /^\/body(?:\[1\])?\/DocFragment(?:\[(\d+)\])?(?=[/.]|$)/.exec(pos);
  return match ? Number(match[1] ?? 1) - 1 : null;
}

function resolvePoint(doc: Document, pos: string): [Node, number] | null {
  const match =
    /^\/body(?:\[1\])?\/DocFragment(?:\[\d+\])?\/body(?:\[1\])?((?:\/[^/]+?)*?)(?:\/text\(\)(?:\[(\d+)\])?)?(?:\.(\d+))?$/.exec(
      pos,
    );
  if (!match || !doc.body) return null;
  let element: Element = doc.body;
  for (const step of match[1].split("/").filter(Boolean)) {
    const [, name, index = "1"] = /^([^[]+)(?:\[(\d+)\])?$/.exec(step) ?? [];
    if (!name) return null;
    const next = Array.from(element.children).filter(
      (el) => el.localName.toLowerCase() === name.toLowerCase(),
    )[Number(index) - 1];
    if (!next) return null;
    element = next;
  }
  const offset = Number(match[3] ?? 0);
  if (!/\/text\(\)/.test(pos)) {
    return [element, Math.min(offset, element.childNodes.length)];
  }

  const run = textRuns(element)[Number(match[2] ?? 1) - 1];
  if (!run) return null;
  const text = runText(run);
  let raw = text.length;
  walkCollapsed(text, isPre(run[0]), (i, collapsed) => {
    if (collapsed < offset) return false;
    raw = i;
    return true;
  });
  for (const node of run) {
    if (raw <= node.data.length) return [node, raw];
    raw -= node.data.length;
  }
  return null;
}

export function xpointersToRange(doc: Document, pos0: string, pos1: string): Range | null {
  const start = resolvePoint(doc, pos0);
  const end = resolvePoint(doc, pos1);
  if (!start || !end) return null;
  const range = doc.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return range;
}

const comparable = (text: string) => text.replace(/[\s\u00ad]+/g, "");

/**
 * 定位标注并核对原文；两端 DOM 不一致导致位置偏移时，改用原文查找，
 * 找不到或不唯一则返回 null（宁可不画，也不画错地方）
 */
export function locateXPointer(
  doc: Document,
  { pos0, pos1, text }: { pos0: string; pos1?: string | null; text: string },
): Range | null {
  const range = xpointersToRange(doc, pos0, pos1 ?? pos0);
  if (!text.trim()) return range;
  if (range && comparable(range.toString()) === comparable(text)) return range;
  const matches = findInDocument(doc, text.trim(), 2);
  return matches.length === 1 ? matches[0].range : null;
}
