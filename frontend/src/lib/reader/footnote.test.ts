import { describe, expect, it } from "vitest";
import { isNoteLink, readNote } from "./footnote";

const parse = (body: string) =>
  new DOMParser().parseFromString(`<body>${body}</body>`, "text/html");
const link = (body: string) => isNoteLink(parse(body).querySelector("a")!);

async function read(body: string, link = "<a></a>") {
  const id = "n1";
  const book: FoliateBook = {
    sections: [{ createDocument: () => parse(body) }],
    resolveHref: () => ({ index: 0, anchor: (doc) => doc.getElementById(id) }),
  };
  const note = await readNote(book, parse(link).querySelector("a")!, `#${id}`);
  return note && (note.href ? note.text : { inline: note.text });
}

describe("isNoteLink", () => {
  it.each([
    '<p>正文<a href="#n1">注</a></p>',
    '<p>正文<a href="#n1">[注1]</a></p>',
    '<p>正文<a href="#n1">〔12〕</a></p>',
    '<p>正文<sup><a href="#n1">1</a></sup></p>',
    '<p>正文<a href="#n1"><sup>1</sup></a></p>',
    '<p>正文<a class="duokan-footnote" href="#n1"><img src="note.png"></a></p>',
    '<p>正文<a href="#n1"><img src="note.png"></a></p>',
    '<p><a epub:type="noteref" href="#n1">1</a></p>',
  ])("识别注释链接 %s", (body) => expect(link(body)).toBe(true));

  it.each([
    '<p>参见<a href="ch2.html">第二章</a></p>',
    '<p>苹果，<a href="#p12">12</a></p>',
    '<p id="n1"><a href="#r1">[1]</a> 注释内容</p>',
    '<p>[1] 甲<br><a href="#r2">[2]</a> 乙</p>',
    '<p>注释内容 <a role="doc-backlink" href="#r1">*</a></p>',
  ])("普通链接与返回链接仍然跳转 %s", (body) => expect(link(body)).toBe(false));
});

describe("readNote", () => {
  it("目标是行内锚点时取整段", async () => {
    expect(await read('<p><a id="n1" href="#r1">[1]</a> 注释\n  <i>内容</i></p><p>下一条</p>')).toBe(
      "[1] 注释 内容",
    );
  });

  it("目标是段落前的空锚点时取后面的段落", async () => {
    expect(await read('<div><a id="n1"></a><p>注释一</p><p>注释二</p></div>')).toBe("注释一");
    expect(await read('<a id="n1"></a><p>注释一</p>')).toBe("注释一");
  });

  it("保留分段并去掉返回箭头与脚本", async () => {
    expect(
      await read(
        '<ol><li id="n1"><p>甲</p><p>乙<br>丙 <a href="#r1">↩</a></p><script>x</script></li></ol>',
      ),
    ).toBe("甲\n乙\n丙");
  });

  it("注释全文写在图片属性里时不依赖链接目标", async () => {
    const image = (attrs: string) => `<a><img class="epub-footnote" ${attrs}></a>`;
    expect(await read("<p>正文</p>", image('alt="全文" zy-footnote="全文"'))).toEqual({
      inline: "全文",
    });
    expect(await read("<p>正文</p>", image('alt="全文"'))).toEqual({ inline: "全文" });
    expect(await read('<p id="n1">目标</p>', image('alt="图标"'))).toBe("目标");
    expect(await read("<p>正文</p>", image('alt="注"'))).toBeNull();
  });

  it("目标是标题、正文整体或不存在时返回 null", async () => {
    expect(await read('<h2 id="n1">第二章</h2>')).toBeNull();
    expect(await read('<a id="n1">x</a>')).toBeNull();
    expect(await read("<p>正文</p>")).toBeNull();
  });
});
