import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true,

    /**
     * Concurrency and timeouts are set together, because they are the same
     * problem seen twice.
     *
     * Most of the UI suites mount the whole application — sidebar, tabs, editor
     * and response pane — and then drive it with real user events. That is
     * CPU-bound work in jsdom, and running one worker per core oversubscribes
     * the machine: every suite slows down at once and the slowest tests start
     * tripping the timeout on contention alone, which looks like a failure and
     * is not one.
     *
     * Three workers keeps the wall clock close to what more would give while
     * leaving each test enough of a core to finish predictably. The timeout is
     * then set well above the slowest observed test (~14s) rather than just
     * above it, so a busy machine does not turn a green suite red.
     */
    poolOptions: {
      threads: { maxThreads: 3, minThreads: 1 },
    },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
