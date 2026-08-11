import { invoke } from "@tauri-apps/api/core";
import type { HttpResult, RequestSpec } from "./types";

/** A value captured from an earlier response, for this session only. */
export interface RuntimeVariableInput {
  name: string;
  value: string;
  secret: boolean;
}

/**
 * Sends a request.
 *
 * The spec goes over exactly as typed — `{{variables}}` and all. Resolution and
 * authorization happen on the Rust side, so secret values never enter the
 * webview.
 *
 * `runtime` carries variables captured from earlier responses. They override
 * the environment, and the ones marked secret are scrubbed from logs like any
 * other credential.
 */
export async function executeRequest(
  spec: RequestSpec,
  environmentId: string | null,
  runtime: RuntimeVariableInput[] | null = null,
): Promise<HttpResult> {
  return invoke<HttpResult>("execute_request", {
    spec,
    environmentId,
    auth: spec.auth,
    runtime,
  });
}

export interface VariablePreview {
  text: string;
  unresolved: string[];
  usedSecrets: string[];
}

/**
 * Resolved text for the UI, with secret values already masked by the backend.
 *
 * Captured variables are included, so the preview shows what would actually be
 * sent rather than reporting a captured name as unresolved.
 */
export async function previewVariables(
  text: string,
  environmentId: string | null,
  runtime: RuntimeVariableInput[] | null = null,
): Promise<VariablePreview> {
  return invoke<VariablePreview>("preview_variables", { text, environmentId, runtime });
}

export async function cancelRequest(requestId: string): Promise<boolean> {
  return invoke<boolean>("cancel_request", { requestId });
}

export interface LicenseState {
  plan: "free" | "pro" | "team";
  source: "none" | "developer";
  available: string[];
  planned: string[];
}

export interface AppInfo {
  version: string;
  channel: string;
  build: string;
  logFile: string | null;
  databaseFile: string | null;
  secretStore: string;
  schemaVersion: number;
  license: LicenseState;
}

export async function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
