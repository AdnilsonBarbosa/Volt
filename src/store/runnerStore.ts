import { create } from "zustand";
import { executeRequest } from "../core/api";
import * as storage from "../core/storage";
import { fromSavedRequest, getRequest } from "../core/storage";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import { runtimeVariables, useRuntimeStore } from "./runtimeStore";
import { runTests, toRunnerAssertions } from "../core/tests/run";
import { persistCaptures } from "../core/tests/persist";
import { notify } from "../core/notify";
import { collectRequests, targetName, toRunItems, type RunTarget } from "../core/runner/collect";
import {
  DEFAULT_RUN_OPTIONS,
  evaluate,
  summarise,
  type RunItem,
  type RunOptions,
  type RunRecord,
  type RunSummary,
} from "../core/runner/types";
import type { DataSet } from "../core/runner/data";
import { buildReport, toHtml, toJson } from "../core/runner/report";
import type { RuntimeVariableInput } from "../core/api";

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
  /** How the next run is driven. Kept between runs, like any other form. */
  options: RunOptions;
  /** The data file, when one is loaded. One iteration per row. */
  data: DataSet | null;
  /** When the current run began, for the report. */
  startedAt: number;
  /** What was last run, so it can be run again with different options. */
  lastTarget: RunTarget | null;

  setOptions: (options: Partial<RunOptions>) => void;
  setData: (data: DataSet | null) => void;
  /** Opens the panel on a target without running it, so options can be set. */
  prepare: (target: RunTarget) => void;
  start: (target: RunTarget) => Promise<void>;
  cancel: () => void;
  close: () => void;
  reset: () => void;
  /** The finished run as a file. `null` when there is nothing to report. */
  report: (format: "json" | "html") => { name: string; contents: string } | null;
}

/**
 * Set while a run is in flight; checked between requests.
 *
 * Deliberately outside the store: reading it through `get()` would see a
 * snapshot, and cancellation has to observe the newest value.
 */
let cancelRequested = false;

/** Waits between requests, for a server that rate-limits. */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const useRunnerStore = create<RunnerState>((set, get) => ({
  phase: "idle",
  title: "",
  queue: [],
  records: [],
  summary: null,
  currentIndex: -1,
  open: false,
  options: { ...DEFAULT_RUN_OPTIONS },
  data: null,
  startedAt: 0,
  lastTarget: null,

  setOptions: (options) => set((state) => ({ options: { ...state.options, ...options } })),

  setData: (data) => set({ data }),

  prepare: (target) => {
    const tree = useLibraryStore.getState().tree;
    set({
      open: true,
      phase: "idle",
      lastTarget: target,
      title: targetName(tree, target),
      queue: [],
      records: [],
      summary: null,
      currentIndex: -1,
    });
  },

  start: async (target) => {
    if (get().phase === "running") return;

    const library = useLibraryStore.getState();
    const tree = library.tree;

    const requests = collectRequests(tree, target);
    if (requests.length === 0) {
      notify("There is nothing to run in there.", "info");
      return;
    }

    const { options, data } = get();
    // A data file decides the count: one pass per row is the whole point of
    // loading one, and an iteration setting beside it would only disagree.
    const iterations = data ? data.rows.length : Math.max(1, Math.floor(options.iterations));

    const base = toRunItems(tree, requests);
    // The queue covers every pass, so progress is a real fraction rather than
    // a bar that reaches the end and starts again.
    const queue = Array.from({ length: iterations }, (_, pass) =>
      base.map((item) => ({ ...item, iteration: pass + 1 })),
    ).flat();

    cancelRequested = false;
    const started = Date.now();
    set({
      phase: "running",
      open: true,
      title: targetName(tree, target),
      queue,
      records: [],
      summary: null,
      currentIndex: 0,
      startedAt: started,
      lastTarget: target,
    });

    const environmentId = library.activeEnvironmentId;
    const records: RunRecord[] = [];

    outer: for (let pass = 0; pass < iterations; pass += 1) {
      // The row's columns become variables for this pass only.
      const row = data?.rows[pass];
      const dataVariables: RuntimeVariableInput[] = row
        ? Object.entries(row).map(([name, value]) => ({ name, value, secret: false }))
        : [];

      for (let index = 0; index < requests.length; index += 1) {
        if (cancelRequested) break outer;

        const position = pass * requests.length + index;
        set({ currentIndex: position });

        // Between requests, never before the first: a delay the user set to
        // stay under a rate limit should not also delay the run starting.
        if (position > 0 && options.delayMs > 0) {
          await sleep(options.delayMs);
          if (cancelRequested) break outer;
        }

        const summaryRow = requests[index];
        const queued = queue[position];

        // Load the full request: the tree only carries what the sidebar needs.
        let spec;
        // Kept beside the spec because that is where an inherited authorization
        // is looked up, and `fromSavedRequest` does not carry it.
        let collectionId: string | null = null;
        try {
          const saved = await getRequest(summaryRow.id);
          spec = fromSavedRequest(saved);
          collectionId = saved.collectionId;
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
          if (options.stopOnFailure) break outer;
          continue;
        }

        // Cancellation between the load and the send.
        if (cancelRequested) break outer;

        // Data last, so a column wins over a captured value of the same name:
        // the file is what the user chose for this run.
        const result = await executeRequest(
          spec,
          environmentId,
          [...(runtimeVariables() ?? []), ...dataVariables],
          collectionId,
          library.activeWorkspaceId,
        );

        // Assertions decide the outcome; captures feed the requests that follow,
        // which is what makes a login-then-use chain work in a run.
        const outcome = runTests(result, spec.tests);
        useRuntimeStore.getState().capture(outcome.variables);

        // A rule pointed at an environment means it there too, or the value the
        // run captured would be gone the moment Fogo closes.
        const captureTarget = spec.tests?.captureTarget;
        if (captureTarget && outcome.variables.length > 0) {
          await persistCaptures(captureTarget, outcome.variables);
        }

        const assertions = toRunnerAssertions(outcome);
        const verdict = evaluate(result, assertions);

        records.push({
          item: { ...queued, request: spec },
          outcome: verdict,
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

        if (verdict === "failed" && options.stopOnFailure) {
          notify("Stopped at the first failure.", "warning");
          break outer;
        }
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

  report: (format) => {
    const { title, summary, records, startedAt, data, options } = get();
    if (!summary) return null;

    const built = buildReport({
      title,
      startedAt,
      summary,
      iterations: data ? data.rows.length : Math.max(1, Math.floor(options.iterations)),
      dataFile: data?.name ?? null,
      records,
    });

    // A stable, sortable name: reports pile up in a downloads folder.
    const stamp = new Date(startedAt).toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "run";

    return format === "json"
      ? { name: `${slug}-${stamp}.json`, contents: toJson(built) }
      : { name: `${slug}-${stamp}.html`, contents: toHtml(built) };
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
      lastTarget: null,
      // How a run is driven goes back to the default too. Leaving a data file
      // or "stop at first failure" behind means the next run quietly behaves
      // like the last one for reasons nothing on screen explains.
      data: null,
      options: { ...DEFAULT_RUN_OPTIONS },
      startedAt: 0,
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
