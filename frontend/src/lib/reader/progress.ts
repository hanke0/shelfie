import type { ReadingProgress } from "@/api/generated/models";

/** 本机保存的阅读位置：断网等原因未能同步到服务端时据此恢复 */
export interface LocalProgress {
  progress: ReadingProgress;
  savedAt: number;
  synced: boolean;
}

const storageKey = (userId: string, bookId: string) => `shelfie_progress:${userId}:${bookId}`;

export function readLocalProgress(userId: string, bookId: string): LocalProgress | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(userId, bookId)) ?? "null");
    return value?.progress && typeof value.savedAt === "number" ? (value as LocalProgress) : null;
  } catch {
    return null;
  }
}

export function writeLocalProgress(userId: string, bookId: string, value: LocalProgress) {
  try {
    localStorage.setItem(storageKey(userId, bookId), JSON.stringify(value));
  } catch {
    /* 存储不可用时只依赖服务端 */
  }
}

/** 本机有未同步且更新的进度时用本机的，否则以服务端（可能来自其他设备）为准 */
export function pickStartProgress(
  server: ReadingProgress | null | undefined,
  serverUpdatedAt: string | null | undefined,
  local: LocalProgress | null,
): { progress: ReadingProgress | null; fromLocal: boolean } {
  if (local && !local.synced) {
    const serverTime = server && serverUpdatedAt ? Date.parse(serverUpdatedAt) : 0;
    if (!(serverTime > local.savedAt)) return { progress: local.progress, fromLocal: true };
  }
  return { progress: server ?? null, fromLocal: false };
}

export type SyncStatus = "idle" | "saving" | "saved" | "error";

interface ProgressSaverOptions {
  save: (progress: ReadingProgress, keepalive: boolean) => Promise<unknown>;
  persist: (value: LocalProgress) => void;
  onStatus: (status: SyncStatus) => void;
  delay?: number;
  retryDelay?: number;
}

/**
 * 自动保存阅读进度：立即写本机，防抖后写服务端。
 * 同一时间只有一个请求在途，保证旧进度不会晚到并覆盖新进度；失败自动重试。
 */
export class ProgressSaver {
  #pending: LocalProgress | null = null;
  #inFlight = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;
  readonly #options: Required<ProgressSaverOptions>;

  constructor(options: ProgressSaverOptions) {
    this.#options = { delay: 1500, retryDelay: 10_000, ...options };
  }

  update(progress: ReadingProgress) {
    this.#pending = { progress, savedAt: Date.now(), synced: false };
    this.#options.persist(this.#pending);
    this.#schedule(this.#options.delay);
  }

  #schedule(delay: number) {
    clearTimeout(this.#timer);
    if (!this.#disposed) {
      this.#timer = setTimeout(() => void this.flush(), delay);
    }
  }

  /** `keepalive`：页面即将关闭，请求需在卸载后继续发送，且不等待在途请求 */
  async flush({ keepalive = false } = {}): Promise<void> {
    clearTimeout(this.#timer);
    const { save, persist, onStatus, retryDelay } = this.#options;
    const current = this.#pending;
    if (!current || (this.#inFlight && !keepalive)) return;

    this.#inFlight = true;
    onStatus("saving");
    try {
      await save(current.progress, keepalive);
      if (this.#pending === current) {
        this.#pending = null;
        persist({ ...current, synced: true });
      }
      onStatus("saved");
    } catch {
      onStatus("error");
      this.#inFlight = false;
      this.#schedule(retryDelay);
      return;
    }
    this.#inFlight = false;
    if (this.#pending) await this.flush();
  }

  /** 离开阅读器：发出最后一次保存并停止重试（未成功的留在本机，下次打开时补传） */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.flush();
  }
}
