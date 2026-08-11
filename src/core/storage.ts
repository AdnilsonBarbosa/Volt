/**
 * Typed boundary to the persistence commands.
 *
 * These types mirror `src-tauri/src/storage/models.rs` one-for-one. Nothing
 * outside this file talks to `invoke` for storage, so the whole IPC surface can
 * be seen — and changed — in one place.
 */
import { invoke } from "@tauri-apps/api/core";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue, RequestSpec } from "./types";
import { emptyAuth } from "./types";
import { emptyTests, type RequestTests } from "./tests/types";

export interface EnvironmentVariable {
  id: string;
  name: string;
  /** Always empty for secrets — the value lives in the OS credential vault. */
  value: string;
  secret: boolean;
  enabled: boolean;
  sortOrder: number;
  /**
   * Set by the editor when the user actually typed a new secret value. Without
   * it, saving would overwrite every stored secret with the mask.
   */
  secretDirty?: boolean;
}

export interface Environment {
  id: string;
  workspaceId: string;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  variables: EnvironmentVariable[];
}

export interface Workspace {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface Collection {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface Folder {
  id: string;
  collectionId: string;
  parentFolderId: string | null;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface RequestSummary {
  id: string;
  collectionId: string;
  folderId: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  sortOrder: number;
}

export interface RequestSettings {
  timeoutMs: number;
  followRedirects: boolean;
}

export interface SavedRequest {
  id: string;
  collectionId: string;
  folderId: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  settings: RequestSettings;
  auth: AuthConfig;
  /** Absent on rows written before assertions existed. */
  tests?: RequestTests;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface RequestInput {
  collectionId: string;
  folderId: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  settings: RequestSettings;
  auth: AuthConfig;
  tests: RequestTests;
}

export interface WorkspaceTree {
  collections: Collection[];
  folders: Folder[];
  requests: RequestSummary[];
}

export interface HistorySnapshot {
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  settings: RequestSettings;
  /** At least one credential was withheld, so this cannot be replayed as-is. */
  redacted: boolean;
}

export interface HistoryEntry {
  id: string;
  workspaceId: string;
  method: HttpMethod;
  url: string;
  status: number | null;
  durationMs: number;
  responseSize: number;
  errorKind: string | null;
  executedAt: number;
  snapshot: HistorySnapshot;
}

export interface HistoryInput {
  workspaceId: string;
  method: HttpMethod;
  url: string;
  status: number | null;
  durationMs: number;
  responseSize: number;
  errorKind: string | null;
  snapshot: HistorySnapshot;
}

export interface HistoryQuery {
  workspaceId?: string;
  search?: string;
  method?: string;
  statusClass?: number;
  limit?: number;
  offset?: number;
}

export interface Bootstrap {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  state: Record<string, string>;
  databasePath: string | null;
  schemaVersion: number;
  storageWarning: string | null;
  environments: Environment[];
  activeEnvironmentId: string | null;
  /** Name of the vault secrets are kept in, e.g. "Windows Credential Manager". */
  secretStore: string;
  /** True when secrets will not survive a restart. */
  secretStoreDegraded: boolean;
}

/** The shape every storage command rejects with. */
export interface StorageFailure {
  kind: string;
  message: string;
  hint: string | null;
}

export function isStorageFailure(error: unknown): error is StorageFailure {
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    "message" in error
  );
}

/** Turns any rejection into something worth showing a person. */
export function describeFailure(error: unknown): StorageFailure {
  if (isStorageFailure(error)) return error;
  return {
    kind: "unknown",
    message: "Something went wrong while saving.",
    hint: "Check the log file for details.",
  };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export const bootstrap = () => invoke<Bootstrap>("bootstrap");

export const listWorkspaces = () => invoke<Workspace[]>("list_workspaces");
export const createWorkspace = (name: string) => invoke<Workspace>("create_workspace", { name });
export const renameWorkspace = (id: string, name: string) =>
  invoke<Workspace>("rename_workspace", { id, name });
export const deleteWorkspace = (id: string) => invoke<void>("delete_workspace", { id });

export const loadWorkspaceTree = (workspaceId: string) =>
  invoke<WorkspaceTree>("load_workspace_tree", { workspaceId });

export const listEnvironments = (workspaceId: string) =>
  invoke<Environment[]>("list_environments", { workspaceId });
export const createEnvironment = (workspaceId: string, name: string) =>
  invoke<Environment>("create_environment", { workspaceId, name });
export const renameEnvironment = (id: string, name: string) =>
  invoke<Environment>("rename_environment", { id, name });
export const deleteEnvironment = (id: string) => invoke<void>("delete_environment", { id });
export const duplicateEnvironment = (id: string) =>
  invoke<Environment>("duplicate_environment", { id });
export const setEnvironmentVariables = (id: string, variables: EnvironmentVariable[]) =>
  invoke<Environment>("set_environment_variables", { id, variables });

export const createCollection = (workspaceId: string, name: string, description?: string) =>
  invoke<Collection>("create_collection", { workspaceId, name, description });
export const renameCollection = (id: string, name: string) =>
  invoke<Collection>("rename_collection", { id, name });
export const deleteCollection = (id: string) => invoke<void>("delete_collection", { id });
export const duplicateCollection = (id: string) => invoke<Collection>("duplicate_collection", { id });

export const createFolder = (
  collectionId: string,
  parentFolderId: string | null,
  name: string,
) => invoke<Folder>("create_folder", { collectionId, parentFolderId, name });
export const renameFolder = (id: string, name: string) =>
  invoke<Folder>("rename_folder", { id, name });
export const deleteFolder = (id: string) => invoke<void>("delete_folder", { id });
export const duplicateFolder = (id: string) => invoke<Folder>("duplicate_folder", { id });
export const moveFolder = (id: string, collectionId: string, parentFolderId: string | null) =>
  invoke<Folder>("move_folder", { id, collectionId, parentFolderId });

export const getRequest = (id: string) => invoke<SavedRequest>("get_request", { id });
export const createRequest = (input: RequestInput) =>
  invoke<SavedRequest>("create_request", { input });
export const updateRequest = (id: string, input: RequestInput) =>
  invoke<SavedRequest>("update_request", { id, input });
export const renameRequest = (id: string, name: string) =>
  invoke<SavedRequest>("rename_request", { id, name });
export const deleteRequest = (id: string) => invoke<void>("delete_request", { id });
export const duplicateRequest = (id: string) => invoke<SavedRequest>("duplicate_request", { id });
export const moveRequest = (id: string, collectionId: string, folderId: string | null) =>
  invoke<SavedRequest>("move_request", { id, collectionId, folderId });

export const reorderCollections = (orderedIds: string[]) =>
  invoke<void>("reorder_collections", { orderedIds });
export const reorderFolders = (orderedIds: string[]) =>
  invoke<void>("reorder_folders", { orderedIds });
export const reorderRequests = (orderedIds: string[]) =>
  invoke<void>("reorder_requests", { orderedIds });

export const recordHistory = (input: HistoryInput) =>
  invoke<HistoryEntry>("record_history", { input });
export const listHistory = (query: HistoryQuery) =>
  invoke<HistoryEntry[]>("list_history", { query });
export const deleteHistoryEntry = (id: string) => invoke<void>("delete_history_entry", { id });
export const clearHistory = (workspaceId: string) =>
  invoke<number>("clear_history", { workspaceId });

export const setAppState = (key: string, value: string) =>
  invoke<void>("set_app_state", { key, value });

// ---------------------------------------------------------------------------
// Mapping between the editor model and the stored model
// ---------------------------------------------------------------------------

/** Everything the editor holds, minus the identity the storage layer owns. */
export function toRequestInput(
  request: RequestSpec,
  collectionId: string,
  folderId: string | null,
  name: string,
): RequestInput {
  return {
    collectionId,
    folderId,
    name,
    method: request.method,
    url: request.url,
    params: request.params,
    headers: request.headers,
    body: request.body,
    settings: {
      timeoutMs: request.timeoutMs,
      followRedirects: request.followRedirects,
    },
    auth: request.auth,
    tests: request.tests ?? emptyTests(),
  };
}

export function fromSavedRequest(saved: SavedRequest): RequestSpec {
  return {
    id: saved.id,
    name: saved.name,
    method: saved.method,
    url: saved.url,
    params: saved.params,
    headers: saved.headers,
    body: saved.body,
    // Requests stored before authorization existed have no auth column value.
    auth: saved.auth ?? emptyAuth(),
    timeoutMs: saved.settings.timeoutMs,
    followRedirects: saved.settings.followRedirects,
    // Likewise for requests stored before tests existed.
    tests: saved.tests ?? emptyTests(),
  };
}
