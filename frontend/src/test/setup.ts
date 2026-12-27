import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom does not implement object URLs, and Vitest's own shim cannot read jsdom >= 31.3 Blobs
URL.createObjectURL = () => "blob:mock";
URL.revokeObjectURL = () => {};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
