import { create } from "zustand";
import { executeRequest } from "../core/api";
import * as storage from "../core/storage";
import { fromSavedRequest, getRequest } from "../core/storage";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import { runtimeVariables, useRuntimeStore } from "./runtimeStore";
import { runTests, toRunnerAssertions } from "../core/tests/run";
import { notify } from "../core/notify";
import { collectRequests, targetName, toRunItems, type RunTarget } from "../core/runner/collect";
import {
  evaluate,
  summarise,
  type RunItem,
  type RunRecord,
  type RunSummary,
} from "../core/runner/types";

/**
 * Runs a collection or folder, one request at a time.
 *
 * Sequential on purpose: collections routinely depend on order — create, then
 * read, then delete — and firing them in parallel would break that for a
 * throughput gain nobody asked for. Each request still executes in Rust, so
 * the window stays responsive throughout.
 */

export type RunPhase = "idle" | "running" | "finished" | "cancelled";

interface RunnerState {
  phase: RunPhase;
  title: string;
  /** Everything the run will cover, known up front so progress is meaningful. */
  queue: Omit<RunItem, "request">[];
  records: RunRecord[];
  summary: RunSummary | null;
  /** Index of the request currently in flight. */
  currentIndex: number;
  /** Whether the panel is on screen. */
  open: boolean;

  start: (target: RunTarget) => Promise<void>;
  cancel: () => void;
  close: () => void;
  reset: () => void;
}

/**
 * Set while a run is in flight; checked between requests.
 *
 * Deliberately outside the store: reading it through `get()` would see a
 * snapshot, and cancellation has to observe the newest value.
 */
let cancelRequested = false;

export const useRunnerStore = create<RunnerState>((set, get) => ({
  phase: "idle",
  title: "",
  queue: [],
  records: [],
  summary: null,
  currentIndex: -1,
  open: false,

  start: async (target) => {
    if (get().phase === "running") return;

    const library = useLibraryStore.getState();
    const tree = library.tree;

    const requests = collectRequests(tree, target);
    if (requests.length === 0) {
      notify("There is nothing to run in there.", "info");
      return;
    }

    cancelRequested = false;
    set({
      phase: "running",
      open: true,
      title: targetName(tree, target),
      queue: toRunItems(tree, requests),
      records: [],
      summary: null,
      currentIndex: 0,
    });

    const environmentId = library.activeEnvironmentId;
    const started = Date.now();
    const records: RunRecord[] = [];

    for (let index = 0; index < requests.length; index += 1) {
      if (cancelRequested) break;
      set({ currentIndex: index });

      const summaryRow = requests[index];
      const queued = get().queue[index];

      // Load the full request: the tree only carries what the sidebar needs.
      let spec;
      try {
        const saved = await getRequest(summaryRow.id);
        spec = fromSavedRequest(saved);
      } catch {
        records.push({
          item: { ...queued, request: null as never },
          outcome: "failed",
          status: null,
          durationMs: 0,
          error: "The request could not be loaded.",
          assertions: [],
        });
        set({ records: [...records] });
        continue;
      }

      // Cancellation between the load and the send.
      if (cancelRequested) break;

      const result = await executeRequest(spec, environmentId, runtimeVariables());

      // Assertions decide the outcome; captures feed the requests that follow,
      // which is what makes a login-then-use chain work in a run.
      const outcome = runTests(result, spec.tests);
      useRuntimeStore.getState().capture(outcome.variables);
      const assertions = toRunnerAssertions(outcome);

      records.push({
        item: { ...queued, request: spec },
        outcome: evaluate(result, assertions),
        status: result.status,
        durationMs: result.durationMs,
        error: result.error?.message ?? null,
        assertions,
      });
      set({ records: [...records] });

      // A run is a series of real executions, so each one belongs in history.
      if (library.activeWorkspaceId && useSettingsStore.getState().recordHistory) {
        void library.recordExecution(historyInput(library.activeWorkspaceId, spec, result));
      }
    }

    // Anything not reached is reported rather than quietly dropped.
    const remaining = get()
      .queue.slice(records.length)
      .map<RunRecord>((item) => ({
        item: { ...item, request: null as never },
        outcome: "skipped",
        status: null,
        durationMs: 0,
        error: null,
        assertions: [],
      }));

    const all = [...records, ...remaining];
    set({
      phase: cancelRequested ? "cancelled" : "finished",
      records: all,
      summary: summarise(all, Date.now() - started),
      currentIndex: -1,
    });
  },

  cancel: () => {
    if (get().phase !== "running") return;
    cancelRequested = true;
    notify("Stopping after the current request…", "info");
  },

  close: () => set({ open: false }),

  reset: () =>
    set({
      phase: "idle",
      title: "",
      queue: [],
      records: [],
      summary: null,
      currentIndex: -1,
      open: false,
    }),
}));

function historyInput(
  workspaceId: string,
  spec: ReturnType<typeof fromSavedRequest>,
  result: Awaited<ReturnType<typeof executeRequest>>,
): storage.HistoryInput {
  return {
    workspaceId,
    method: spec.method,
    // The unresolved URL, as everywhere else: a resolved one can carry a token.
    url: spec.url,
    status: result.status,
    durationMs: result.durationMs,
    responseSize: result.bodyBytes,
    errorKind: result.error?.kind ?? null,
    snapshot: {
      method: spec.method,
      url: spec.url,
      params: spec.params,
      headers: spec.headers,
      body: spec.body,
      settings: { timeoutMs: spec.timeoutMs, followRedirects: spec.followRedirects },
      redacted: false,
    },
  };
}

export type { RunTarget };
