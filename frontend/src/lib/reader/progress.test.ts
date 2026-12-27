import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickStartProgress, ProgressSaver } from "./progress";

describe("pickStartProgress", () => {
  const server = { percent: 10 };
  const local = (savedAt: string, synced = false) => ({
    progress: { percent: 20 },
    savedAt: Date.parse(savedAt),
    synced,
  });

  it("prefers newer unsynced local progress", () => {
    const at = "2026-01-01T00:00:00Z";
    expect(pickStartProgress(server, at, local("2026-01-02T00:00:00Z"))).toEqual({
      progress: { percent: 20 },
      fromLocal: true,
    });
    expect(pickStartProgress(null, null, local(at)).fromLocal).toBe(true);
  });

  it("prefers the server when it is newer or local is already synced", () => {
    const at = "2026-01-03T00:00:00Z";
    expect(pickStartProgress(server, at, local("2026-01-02T00:00:00Z")).progress).toBe(server);
    expect(pickStartProgress(server, at, local("2026-01-04T00:00:00Z", true)).progress).toBe(
      server,
    );
  });
});

describe("ProgressSaver", () => {
  const persist = vi.fn();
  const onStatus = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    persist.mockReset();
    onStatus.mockReset();
  });

  it("debounces requests but persists locally at once", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = new ProgressSaver({ save, persist, onStatus });
    saver.update({ percent: 1 });
    saver.update({ percent: 2 });
    expect(persist).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save.mock.calls).toEqual([[{ percent: 2 }, false]]);
    expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ synced: true }));
    expect(onStatus).toHaveBeenLastCalledWith("saved");
  });

  it("never has two requests in flight and sends the latest afterwards", async () => {
    let finish = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      .mockResolvedValue(undefined);
    const saver = new ProgressSaver({ save, persist, onStatus });
    saver.update({ percent: 1 });
    await vi.advanceTimersByTimeAsync(2000);
    saver.update({ percent: 2 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenLastCalledWith({ percent: 2 }, false);
  });

  it("retries after a failure, and stops once disposed", async () => {
    const save = vi.fn().mockRejectedValue(new Error("offline"));
    const saver = new ProgressSaver({ save, persist, onStatus });
    saver.update({ percent: 1 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(onStatus).toHaveBeenLastCalledWith("error");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    await saver.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(3);
  });
});
