import { useCallback } from "react";
import { executeRequest, cancelRequest, isTauri } from "../core/api";
import { useAppStore } from "../store/appStore";
import { useLibraryStore } from "../store/libraryStore";
import { runtimeVariables, useRuntimeStore } from "../store/runtimeStore";
import { runTests } from "../core/tests/run";
import { useToast } from "../components/ui/Toast";
import { persistCaptures } from "../core/tests/persist";
import type { HttpResult, RequestSpec } from "../core/types";
import type { HistoryInput } from "../core/storage";

/**
 * Builds the history entry for an execution.
 *
 * The URL recorded is the one the user typed, not the resolved one. A resolved
 * URL can carry an API key or a token that came from a secret variable, and
 * `{{baseUrl}}/users` is the more useful thing to see in the list anyway. The
 * backend redacts sensitive parameters on top of this.
 */
function toHistoryInput(
  workspaceId: string,
  spec: RequestSpec,
  result: HttpResult,
): HistoryInput {
  return {
    workspaceId,
    method: spec.method,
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
      settings: {
        timeoutMs: spec.timeoutMs,
        followRedirects: spec.followRedirects,
      },
      // The backend decides what to strip and flips this if it removed anything.
      redacted: false,
    },
  };
}

/**
 * Drives one request through the Rust engine and records it in history.
 *
 * The URL is sent exactly as the user typed it — the engine merges the params
 * table into the query string, so query building lives in one place only.
 */
export function useRequestRunner() {
  const updateTabField = useAppStore((s) => s.updateTabField);
  const toast = useToast();

  const send = useCallback(
    async (tabId: string, spec: RequestSpec) => {
      updateTabField(tabId, "running", true);
      updateTabField(tabId, "response", null);

      try {
        const { activeWorkspaceId, activeEnvironmentId } = useLibraryStore.getState();
        // Where an inherited authorization is looked up. An unsaved tab belongs
        // to no collection, so it has nothing to inherit.
        const collectionId =
          useAppStore.getState().tabs.find((t) => t.id === tabId)?.saved?.collectionId ?? null;

        const result = await executeRequest(
          spec,
          activeEnvironmentId,
          runtimeVariables(),
          collectionId,
          activeWorkspaceId,
        );
        updateTabField(tabId, "response", result);

        // Tests run against the response the user is looking at, and captures
        // take effect immediately so the next request can use them.
        const outcome = runTests(result, spec.tests);
        updateTabField(tabId, "tests", outcome);

        // Always into the session scope first: that is what makes `{{token}}`
        // usable on the very next send, without waiting for a write to finish.
        useRuntimeStore.getState().capture(outcome.variables);

        // And, when the rules name an environment, into that environment too,
        // which is what makes the value survive a restart.
        const target = spec.tests?.captureTarget;
        if (target && outcome.variables.length > 0) {
          void persistCaptures(target, outcome.variables);
        }

        // A request refused for an unresolved variable never reached the
        // network, so it is not part of the request history.
        if (activeWorkspaceId && result.error?.kind !== "unresolved_variable") {
          void useLibraryStore
            .getState()
            .recordExecution(toHistoryInput(activeWorkspaceId, spec, result));
        }

        if (result.error) {
          toast.show(result.error.message, "error");
        } else if (result.truncated) {
          toast.show("Response was truncated at 50 MB", "warning");
        }
      } catch (err) {
        // A rejected invoke means the IPC call itself failed, not the HTTP
        // request. Surface something actionable instead of a raw exception.
        console.error("execute_request failed", err);
        updateTabField(tabId, "response", {
          requestId: spec.id,
          status: null,
          statusText: null,
          httpVersion: null,
          headers: [],
          body: "",
          bodyBytes: 0,
          truncated: false,
          durationMs: 0,
          contentType: null,
          finalUrl: spec.url,
          error: {
            kind: "internal",
            message: isTauri()
              ? "The request could not be started."
              : "Not running inside the desktop app — the HTTP engine is unavailable.",
            hint: isTauri()
              ? "This is an internal error. Check the log file for details."
              : "Run the app with `npm run tauri dev` instead of opening it in a browser.",
          },
        });
        toast.show("Request could not be started", "error");
      } finally {
        updateTabField(tabId, "running", false);
      }
    },
    [updateTabField, toast],
  );

  const cancel = useCallback(
    (tabId: string, requestId: string) => {
      if (isTauri()) void cancelRequest(requestId);
      updateTabField(tabId, "running", false);
      toast.show("Request canceled", "info");
    },
    [updateTabField, toast],
  );

  return { send, cancel };
}
