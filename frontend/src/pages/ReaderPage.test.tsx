import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReaderFootnote, ReaderViewProps } from "@/components/reader/types";
import { ToastProvider } from "@/context/ToastContext";
import { setAuth } from "@/lib/auth";
import { ReaderPage } from "./ReaderPage";

let view: ReaderViewProps;
const reader = {
  turn: vi.fn(),
  next: vi.fn(),
  prev: vi.fn(),
  goToPercent: vi.fn(),
  goToPosition: vi.fn(),
  clearSelection: vi.fn(),
  goToAnnotation: vi.fn(),
};

vi.mock("@/components/reader/PdfReader", () => ({ PdfReader: () => null }));
vi.mock("@/components/reader/FoliateReader", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    FoliateReader: (props: ReaderViewProps) => {
      view = props;
      useImperativeHandle(props.ref, () => reader as never);
      return null;
    },
  };
});

const patches: unknown[] = [];
const annotationCalls: { method: string; url: string; body?: unknown }[] = [];
const saved = {
  id: 7,
  text: "已有高亮",
  note: "旧笔记",
  color: "green",
  drawer: "lighten",
  pos_format: "xpointer",
  pos0: "/body/DocFragment[1]/body/p/text().0",
};

async function openReader({ path = "a.epub", canEdit = true } = {}) {
  patches.length = 0;
  annotationCalls.length = 0;
  const detail = {
    id: "b1",
    title: "测试书",
    book_file_path: path,
    last_read_at: "2026-01-01T00:00:00Z",
    metadata: {
      title: "测试书",
      reading_progress: { percent: 40, last_position: "epubcfi(/6/4)" },
    },
    permissions: { can_view: true, can_edit: canEdit, can_delete: false },
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/annotations")) {
      const method = init?.method ?? "GET";
      if (method === "GET") return Response.json({ annotations: [saved], bookmarks: [] });
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      annotationCalls.push({ method, url, body });
      return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(saved);
    }
    if (init?.method === "PATCH") patches.push(JSON.parse(init.body as string));
    return Response.json(detail);
  });
  setAuth("t", { id: "u1", username: "u", role: "user" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/books/b1/read"]}>
          <Routes>
            <Route path="/books/:id/read" element={<ReaderPage />} />
            <Route path="/books/:id" element={<p>详情页</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("测试书");
}

const moveTo = (percent: number, moved = true) =>
  act(() => view.onLocation({ percent, position: `epubcfi(/6/${percent})` }, moved));

beforeEach(() => vi.clearAllMocks());

describe("ReaderPage", () => {
  it("starts from the saved progress and saves only real page turns, flushing on leave", async () => {
    await openReader();
    expect(view.start).toMatchObject({ percent: 40, position: "epubcfi(/6/4)" });
    act(() => view.onReady([]));
    moveTo(40, false);
    moveTo(42);
    fireEvent.click(screen.getByLabelText("返回"));
    await screen.findByText("详情页");
    await waitFor(() =>
      expect(patches).toEqual([
        { reading_progress: { percent: 42, last_position: "epubcfi(/6/42)" } },
      ]),
    );
  });

  it("saves progress for view-only members too", async () => {
    await openReader({ canEdit: false });
    act(() => view.onReady([]));
    moveTo(55);
    fireEvent.click(screen.getByLabelText("返回"));
    await screen.findByText("详情页");
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(localStorage.getItem("shelfie_progress:u1:b1")).toContain('"percent":55');
  });

  it("turns pages from the keyboard, but not while typing in search", async () => {
    await openReader();
    act(() => view.onReady([]));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(reader.turn).toHaveBeenCalledExactlyOnceWith("right");
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "ArrowRight" });
    expect(reader.turn).toHaveBeenCalledTimes(1);
  });

  it("jumps only when the slider is released", async () => {
    await openReader();
    act(() => view.onReady([]));
    moveTo(40, false);
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "70" } });
    expect(reader.goToPercent).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(reader.goToPercent).toHaveBeenCalledExactlyOnceWith(70);
  });

  const box = { left: 10, top: 10, right: 90, bottom: 30 };
  const anchor = { text: "选中的字", pos_format: "xpointer", pos0: "p0", pos1: "p1" };

  it("highlights the selection with one click", async () => {
    await openReader();
    act(() => view.onReady([]));
    act(() => view.onLocation({ percent: 1, position: "x", label: "第一章" }, false));
    act(() => view.onSelection({ box, anchor }));
    fireEvent.click(screen.getByLabelText("蓝色"));
    await waitFor(() => expect(screen.queryByLabelText("蓝色")).toBeNull());
    expect(annotationCalls).toMatchObject([
      { method: "POST", body: { ...anchor, color: "blue", note: null, chapter: "第一章" } },
    ]);
    expect((annotationCalls[0].body as { datetime: string }).datetime).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/,
    );
    expect(reader.clearSelection).toHaveBeenCalled();
  });

  it("keeps the note draft when the selection is lost or the page is tapped", async () => {
    await openReader();
    act(() => view.onReady([]));
    act(() => view.onSelection({ box, anchor }));
    fireEvent.click(screen.getByLabelText("写笔记"));
    fireEvent.change(screen.getByLabelText("笔记"), { target: { value: "想法" } });
    act(() => view.onSelection(null));
    act(() => view.onTap("right"));
    expect(reader.turn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => expect(annotationCalls).toHaveLength(1));
    expect(annotationCalls[0].body).toMatchObject({ note: "想法", color: "yellow" });
  });

  it("recolors and deletes an existing annotation", async () => {
    await openReader();
    act(() => view.onReady([]));
    await waitFor(() => expect(view.annotations).toHaveLength(1));
    act(() => view.onAnnotationTap(7, box));
    expect(screen.getByText("旧笔记")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("红色"));
    await waitFor(() => expect(screen.queryByLabelText("红色")).toBeNull());
    act(() => view.onAnnotationTap(7, box));
    fireEvent.click(screen.getByLabelText("删除标注"));
    await waitFor(() => expect(annotationCalls).toHaveLength(2));
    expect(annotationCalls).toMatchObject([
      { method: "PATCH", body: { color: "red", note: "旧笔记" } },
      { method: "DELETE", url: expect.stringMatching(/annotations\/7$/) },
    ]);
  });

  it("shows a footnote without leaving the page, and jumps only on request", async () => {
    await openReader();
    act(() => view.onReady([]));
    const { onFootnote } = view as unknown as { onFootnote: (note: ReaderFootnote) => void };
    const footnote = { box, text: "注释内容", href: "notes.xhtml#n1" };
    act(() => onFootnote(footnote));
    expect(screen.getByText("注释内容")).toBeInTheDocument();
    act(() => view.onTap("right"));
    expect(screen.queryByText("注释内容")).toBeNull();
    expect(reader.turn).not.toHaveBeenCalled();
    expect(reader.goToPosition).not.toHaveBeenCalled();

    act(() => onFootnote(footnote));
    fireEvent.click(screen.getByText("跳转到注释"));
    expect(screen.queryByText("注释内容")).toBeNull();
    expect(reader.goToPosition).toHaveBeenCalledExactlyOnceWith("notes.xhtml#n1");
  });

  it("jumps from the annotation list", async () => {
    await openReader();
    act(() => view.onReady([]));
    fireEvent.click(screen.getByLabelText("标注"));
    fireEvent.click(await screen.findByText("已有高亮"));
    expect(reader.goToAnnotation).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it("offers retry after a failure", async () => {
    await openReader();
    act(() => view.onError(new Error("坏了")));
    expect(screen.getByRole("alert")).toHaveTextContent("坏了");
    fireEvent.click(screen.getByText("重试"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains unsupported formats", async () => {
    await openReader({ path: "a.djvu" });
    expect(screen.getByRole("alert")).toHaveTextContent("暂不支持在线阅读 DJVU 格式");
    expect(screen.queryByText("重试")).toBeNull();
  });
});
