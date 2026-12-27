import { useCallback, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetBook,
  useUpdateBook,
  useUpdateProgress,
  useDeleteBook,
  useListBookAnnotations,
  useGetReadingSummary,
  getGetBookQueryKey,
} from "@/api/generated/books/books";
import { BackLink } from "@/components/BackLink";
import { BookAnnotations } from "@/components/BookAnnotations";
import { BookReadingSummary } from "@/components/BookReadingSummary";
import { TitleCoverImage } from "@/components/TitleCoverImage";
import { useBookCover } from "@/hooks/useBookCover";
import { FileInput } from "@/components/ui/FileInput";
import { updateCoverMultipart } from "@/lib/upload";
import { useConfirmTwice } from "@/context/ConfirmContext";
import { useApiAction } from "@/hooks/useApiAction";
import { displayLanguageValue } from "@/data/iso639-1";
import { CategorySelect } from "@/components/CategorySelect";
import { LanguageCombobox } from "@/components/ui/LanguageCombobox";
import { RatingPicker } from "@/components/ui/RatingPicker";
import { prepareMetadataForSave } from "@/lib/book-metadata";
import { downloadBookFile } from "@/lib/download";
import type { BookMetadata } from "@/api/generated/models";
import styles from "./BookDetailPage.module.css";

type ActionKind = "save" | "download" | "progress" | "cover" | "delete" | null;

function fileFormatLabel(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (!ext) return "—";
  return ext.toUpperCase();
}

function syncStatusLabel(status: string): string {
  if (status === "synced") return "已同步";
  if (status === "orphan") return "孤儿记录";
  return status;
}

function FieldRow({
  label,
  children,
  wide,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`${styles.field} ${wide ? styles.fieldWide : ""}`}>
      <span className={styles.fieldLabel}>{label}</span>
      <div className={styles.fieldBody}>{children}</div>
    </div>
  );
}

function ReadonlyValue({ children }: { children: ReactNode }) {
  return <span className={styles.fieldReadonly}>{children}</span>;
}

export function BookDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: book, isLoading } = useGetBook(id);
  const { data: annotations } = useListBookAnnotations(id);
  const { data: readingSummary } = useGetReadingSummary(id);
  const updateBook = useUpdateBook();
  const updateProgress = useUpdateProgress();
  const deleteBook = useDeleteBook();
  const confirmTwice = useConfirmTwice();
  const run = useApiAction();

  const [coverVersion, setCoverVersion] = useState(0);
  const cover = useBookCover(id, { version: coverVersion });
  const [actionBusy, setActionBusy] = useState<ActionKind>(null);

  // 草稿为 null 表示未编辑，直接展示服务端数据；后台刷新不会覆盖进行中的编辑
  const [metaDraft, setMetaForm] = useState<BookMetadata | null>(null);
  const [pageDraft, setCurrentPage] = useState<string | null>(null);
  const [percentDraft, setPercent] = useState<string | null>(null);
  const [draftBookId, setDraftBookId] = useState(id);
  if (draftBookId !== id) {
    setDraftBookId(id);
    setMetaForm(null);
    setCurrentPage(null);
    setPercent(null);
  }

  const metaForm = metaDraft ?? book?.metadata;
  const serverProgress = book?.metadata.reading_progress;
  const currentPage = pageDraft ?? String(serverProgress?.current_page ?? "");
  const percent = percentDraft ?? String(serverProgress?.percent ?? "");

  const saveMetadata = useCallback(async () => {
    if (!book || !metaForm) return;
    setActionBusy("save");
    await run(
      async () => {
        const metadata = prepareMetadataForSave(metaForm, book);
        await updateBook.mutateAsync({ id, data: { metadata } });
        await qc.invalidateQueries({ queryKey: getGetBookQueryKey(id) });
        await qc.invalidateQueries({ queryKey: ["/home"] });
        setMetaForm(null);
      },
      { successMessage: "元数据已保存", errorMessage: "保存失败" },
    );
    setActionBusy(null);
  }, [book, metaForm, id, run, updateBook, qc]);

  const saveProgress = useCallback(async () => {
    if (!book) return;
    setActionBusy("progress");
    await run(
      async () => {
        await updateProgress.mutateAsync({
          id,
          data: {
            reading_progress: {
              current_page: currentPage ? Number(currentPage) : undefined,
              percent: percent ? Number(percent) : undefined,
            },
          },
        });
        await qc.invalidateQueries({ queryKey: getGetBookQueryKey(id) });
        await qc.invalidateQueries({ queryKey: ["/home"] });
        setCurrentPage(null);
        setPercent(null);
      },
      { successMessage: "阅读进度已更新", errorMessage: "更新失败" },
    );
    setActionBusy(null);
  }, [book, id, run, updateProgress, qc, currentPage, percent]);

  const handleDelete = useCallback(async () => {
    if (!metaForm) return;
    if (
      !(await confirmTwice(
        `确定删除《${metaForm.title}》？`,
        "再次确认：删除后图书文件与记录将无法恢复，确定继续吗？",
      ))
    ) {
      return;
    }
    setActionBusy("delete");
    const ok = await run(
      async () => {
        await deleteBook.mutateAsync({ id });
        qc.removeQueries({ queryKey: getGetBookQueryKey(id) });
        await qc.invalidateQueries({ queryKey: ["/home"] });
        await qc.invalidateQueries({ queryKey: ["/books"] });
      },
      { errorMessage: "删除失败" },
    );
    setActionBusy(null);
    if (ok) navigate("/");
  }, [metaForm, confirmTwice, run, deleteBook, id, qc, navigate]);

  const handleCoverChange = useCallback(
    async (file: File) => {
      setActionBusy("cover");
      await run(
        async () => {
          await updateCoverMultipart(id, file);
          await qc.invalidateQueries({ queryKey: getGetBookQueryKey(id) });
          setCoverVersion((v) => v + 1);
        },
        { successMessage: "封面已更新", errorMessage: "更换封面失败" },
      );
      setActionBusy(null);
    },
    [id, run, qc],
  );

  const handleDownload = useCallback(async () => {
    if (!metaForm) return;
    setActionBusy("download");
    await run(
      () => downloadBookFile(id, metaForm.title),
      { successMessage: "下载已开始", errorMessage: "下载失败" },
    );
    setActionBusy(null);
  }, [id, metaForm, run]);

  if (isLoading || !book || !metaForm) {
    return (
      <div className="app-shell">
        <p>加载中…</p>
      </div>
    );
  }

  const canEdit = book.permissions?.can_edit;
  const canDelete = book.permissions?.can_delete;
  const isBusy = actionBusy !== null;
  const format = fileFormatLabel(book.book_file_path);
  const category = metaForm.category || book.category;

  const textFields: { key: keyof BookMetadata; label: string }[] = [
    { key: "translator", label: "译者" },
    { key: "publisher", label: "出版社" },
    { key: "isbn", label: "ISBN" },
    { key: "original_title", label: "原作名" },
    { key: "series", label: "丛书" },
    { key: "notes", label: "备注" },
  ];

  const renderTextField = (key: keyof BookMetadata, label: string, wide = false) => (
    <FieldRow key={key} label={label} wide={wide}>
      {canEdit ? (
        <input
          value={String(metaForm[key] ?? "")}
          onChange={(e) => setMetaForm({ ...metaForm, [key]: e.target.value })}
        />
      ) : (
        <ReadonlyValue>{String(metaForm[key] ?? "—")}</ReadonlyValue>
      )}
    </FieldRow>
  );

  return (
    <div className={`app-shell ${styles.page}`}>
      <BackLink />

      <div className={styles.layout}>
        <aside className={styles.coverCol}>
          <div className={styles.coverBox}>
            {cover.src ? (
              <img src={cover.src} alt={metaForm.title} />
            ) : cover.missing ? (
              <TitleCoverImage
                title={metaForm.title}
                author={metaForm.author}
                className={styles.coverPh}
              />
            ) : null}
            {canEdit && (
              <FileInput
                variant="link"
                accept=".jpg,.jpeg,.png"
                onChange={(f) => {
                  if (f) void handleCoverChange(f);
                }}
                placeholder="更换封面"
                className={styles.coverUpload}
              />
            )}
          </div>

          <div className={styles.sideBlock}>
            <p className={styles.sideLabel}>阅读进度</p>
            <div className={styles.progressRow}>
              <label>
                当前页
                <input
                  type="number"
                  value={currentPage}
                  onChange={(e) => setCurrentPage(e.target.value)}
                />
              </label>
              <label>
                百分比
                <input
                  type="number"
                  step="0.1"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={isBusy}
                onClick={() => void saveProgress()}
              >
                {actionBusy === "progress" ? "…" : "更新"}
              </button>
            </div>
          </div>

          <div className={styles.sideBlock}>
            <p className={styles.sideLabel}>阅读状态与统计</p>
            <BookReadingSummary summary={readingSummary} />
          </div>

          {canDelete && (
            <button
              type="button"
              className={`btn btn-danger ${styles.deleteBtn}`}
              disabled={isBusy}
              onClick={() => void handleDelete()}
            >
              {actionBusy === "delete" ? "删除中…" : "删除图书"}
            </button>
          )}
        </aside>

        <main className={styles.infoCol}>
          <header className={styles.bookHeader}>
            <h1>{metaForm.title}</h1>
            {metaForm.author?.trim() ? (
              <p className={styles.subtitle}>{metaForm.author}</p>
            ) : null}
            <p className={styles.metaLine}>
              <span className={styles.metaAccent}>{format}</span>
              {" · "}
              {syncStatusLabel(book.sync_status)}
              {category ? ` · ${category}` : ""}
            </p>
          </header>

          <div className={styles.actionBar}>
            <Link to={`/books/${id}/read`} className="btn">
              {(book.reading_percent ?? 0) > 0
                ? `继续阅读 · ${Math.round(Math.min(book.reading_percent ?? 0, 100))}%`
                : "开始阅读"}
            </Link>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={isBusy}
              onClick={() => void handleDownload()}
            >
              {actionBusy === "download" ? "下载中…" : "下载"}
            </button>
            {canEdit && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={isBusy}
                onClick={() => void saveMetadata()}
              >
                {actionBusy === "save" ? "保存中…" : "保存"}
              </button>
            )}
          </div>

          <p className={styles.sectionLabel}>书目</p>
          <div className={styles.metaGrid}>
            <FieldRow label="书名" wide>
              {canEdit ? (
                <input
                  value={metaForm.title}
                  onChange={(e) => setMetaForm({ ...metaForm, title: e.target.value })}
                />
              ) : (
                <ReadonlyValue>{metaForm.title}</ReadonlyValue>
              )}
            </FieldRow>
            <FieldRow label="作者">
              {canEdit ? (
                <input
                  value={metaForm.author ?? ""}
                  onChange={(e) => setMetaForm({ ...metaForm, author: e.target.value })}
                />
              ) : (
                <ReadonlyValue>{metaForm.author || "—"}</ReadonlyValue>
              )}
            </FieldRow>
            <FieldRow label="评分">
              {canEdit ? (
                <RatingPicker
                  value={metaForm.rating}
                  onChange={(rating) => setMetaForm({ ...metaForm, rating })}
                />
              ) : metaForm.rating ? (
                <ReadonlyValue>{`${metaForm.rating} / 5`}</ReadonlyValue>
              ) : (
                <ReadonlyValue>—</ReadonlyValue>
              )}
            </FieldRow>
            <FieldRow label="分类">
              {canEdit ? (
                <div className={styles.languageField}>
                  <CategorySelect
                    libraryId={book.library_id}
                    value={metaForm.category ?? book.category}
                    onChange={(name) => setMetaForm({ ...metaForm, category: name })}
                    required
                  />
                </div>
              ) : (
                <ReadonlyValue>{category || "—"}</ReadonlyValue>
              )}
            </FieldRow>
            <FieldRow label="语言">
              {canEdit ? (
                <div className={styles.languageField}>
                  <LanguageCombobox
                    value={metaForm.language ?? ""}
                    onChange={(code) => setMetaForm({ ...metaForm, language: code })}
                  />
                </div>
              ) : (
                <ReadonlyValue>{displayLanguageValue(metaForm.language)}</ReadonlyValue>
              )}
            </FieldRow>
            {textFields.map(({ key, label }) =>
              renderTextField(key, label, key === "notes"),
            )}
            <FieldRow label="出版日期">
              {canEdit ? (
                <input
                  type="month"
                  value={metaForm.publish_date ?? ""}
                  onChange={(e) =>
                    setMetaForm({ ...metaForm, publish_date: e.target.value })
                  }
                />
              ) : (
                <ReadonlyValue>{metaForm.publish_date || "—"}</ReadonlyValue>
              )}
            </FieldRow>
            <FieldRow label="页数">
              {canEdit ? (
                <input
                  type="number"
                  value={metaForm.page_count ?? ""}
                  onChange={(e) =>
                    setMetaForm({
                      ...metaForm,
                      page_count: e.target.value ? Number(e.target.value) : undefined,
                    })
                  }
                />
              ) : (
                <ReadonlyValue>{metaForm.page_count ?? "—"}</ReadonlyValue>
              )}
            </FieldRow>
          </div>

          <p className={styles.sectionLabel}>文件</p>
          <div className={styles.fileGrid}>
            <FieldRow label="MD5" wide>
              <ReadonlyValue>
                <code className={styles.hashCell}>{book.metadata.file_md5 ?? "—"}</code>
              </ReadonlyValue>
            </FieldRow>
            <FieldRow label="Partial MD5" wide>
              <ReadonlyValue>
                <code className={styles.hashCell}>{book.metadata.partial_md5 ?? "—"}</code>
              </ReadonlyValue>
            </FieldRow>
            <FieldRow label="SHA-256" wide>
              <ReadonlyValue>
                <code className={styles.hashCell}>{book.metadata.file_sha256 ?? "—"}</code>
              </ReadonlyValue>
            </FieldRow>
          </div>

          <BookAnnotations data={annotations} />
        </main>
      </div>
    </div>
  );
}
