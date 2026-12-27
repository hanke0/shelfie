import { clearAuth, getToken } from "@/lib/auth";

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api/v1";

export function bookFileUrl(bookId: string): string {
  return new URL(`${API_BASE}/books/${bookId}/download`, window.location.href).href;
}

export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 与 customFetch 一致：令牌失效时退回登录页 */
export function handleUnauthorized() {
  clearAuth();
  window.location.href = "/login";
}

/** 下载整个文件；`onProgress` 为 0–1，长度未知时不回调 */
export async function fetchBookFile(
  bookId: string,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<Blob> {
  const res = await fetch(bookFileUrl(bookId), { headers: authHeaders(), signal });
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? "图书文件加载失败");
  }
  const total = Number(res.headers.get("Content-Length"));
  if (!res.body || !total) return res.blob();

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(Math.min(1, received / total));
  }
  return new Blob(chunks);
}
