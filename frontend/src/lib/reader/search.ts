export interface TextMatch {
  range: Range;
  before: string;
  match: string;
  after: string;
}

const CONTEXT = 32;
const IGNORED = "script, style, title, head";

const collapse = (text: string) => text.replace(/\s+/g, " ");

/** 在文档正文中查找（忽略大小写），匹配可跨越行内元素 */
export function findInDocument(doc: Document, query: string, limit: number): TextMatch[] {
  const needle = query.toLowerCase();
  if (!needle || !doc.body) return [];

  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.data || node.parentElement?.closest(IGNORED)) continue;
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }

  // 个别字符（如 İ）转小写后长度会变，偏移会错位，此时退回区分大小写
  const lower = text.toLowerCase();
  const sameLength = lower.length === text.length;
  const haystack = sameLength ? lower : text;
  const target = sameLength ? needle : query;

  const matches: TextMatch[] = [];
  let cursor = 0;
  for (
    let index = haystack.indexOf(target);
    index !== -1 && matches.length < limit;
    index = haystack.indexOf(target, index + target.length)
  ) {
    const end = index + target.length;
    while (starts[cursor + 1] <= index) cursor++;
    let endCursor = cursor;
    while (starts[endCursor + 1] < end) endCursor++;

    const range = doc.createRange();
    range.setStart(nodes[cursor], index - starts[cursor]);
    range.setEnd(nodes[endCursor], end - starts[endCursor]);
    matches.push({
      range,
      before: collapse(text.slice(Math.max(0, index - CONTEXT), index)).trimStart(),
      match: text.slice(index, end),
      after: collapse(text.slice(end, end + CONTEXT)).trimEnd(),
    });
  }
  return matches;
}
