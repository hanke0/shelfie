import { hardenBook } from "./harden-book";
import { sha1 } from "./sha1";

const DRM_MESSAGE = "本书受 DRM 加密保护，无法在线阅读";

async function openEpub(file: Blob): Promise<FoliateBook> {
  const [{ EPUB }, zip] = await Promise.all([
    import("foliate-js/epub.js"),
    import("foliate-js/vendor/zip.js"),
  ]);
  zip.configure({ useWebWorkers: false });
  const entries = new Map(
    (await new zip.ZipReader(new zip.BlobReader(file)).getEntries()).map((e) => [e.filename, e]),
  );
  const loadText = (name: string) => entries.get(name)?.getData(new zip.TextWriter()) ?? null;

  // 字体混淆也写在 encryption.xml 里，只有 AES 才是真正的内容加密
  if (/xmlenc#(aes|kw-aes)/i.test((await loadText("META-INF/encryption.xml")) ?? "")) {
    throw new Error(DRM_MESSAGE);
  }

  return new EPUB({
    loadText,
    loadBlob: (name, type) => entries.get(name)?.getData(new zip.BlobWriter(type)) ?? null,
    getSize: (name) => entries.get(name)?.uncompressedSize ?? 0,
    sha1,
  }).init();
}

/** PalmDOC 头（record 0）偏移 12 处为加密类型，非 0 即 DRM */
async function isEncryptedMobi(file: Blob): Promise<boolean> {
  const header = new DataView(await file.slice(78, 82).arrayBuffer());
  const record0 = header.getUint32(0);
  const palmdoc = new DataView(await file.slice(record0, record0 + 14).arrayBuffer());
  return palmdoc.getUint16(12) !== 0;
}

async function openMobi(file: Blob): Promise<FoliateBook> {
  const [{ isMOBI, MOBI }, { unzlibSync }] = await Promise.all([
    import("foliate-js/mobi.js"),
    import("foliate-js/vendor/fflate.js"),
  ]);
  if (!(await isMOBI(file))) throw new Error("文件不是有效的 MOBI 格式");
  if (await isEncryptedMobi(file)) throw new Error(DRM_MESSAGE);
  return new MOBI({ unzlib: unzlibSync }).open(file);
}

export async function openEbook(file: Blob, format: "epub" | "mobi"): Promise<FoliateBook> {
  const book = await (format === "mobi" ? openMobi(file) : openEpub(file));
  if (!book.sections?.length) throw new Error("书籍内容为空或已损坏");
  return hardenBook(book);
}
