import { create } from "zustand";

/**
 * Imperative dialogs.
 *
 * Callers await a result instead of threading open/close state through the
 * component tree: `if (await confirmDelete(...))`. One host renders whichever
 * request is active.
 */

export interface PromptRequest {
  kind: "prompt";
  title: string;
  label: string;
  initialValue: string;
  confirmLabel: string;
  placeholder?: string;
  resolve: (value: string | null) => void;
}

export interface ConfirmRequest {
  kind: "confirm";
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  danger: boolean;
  resolve: (value: boolean) => void;
}

export interface SaveRequestTarget {
  name: string;
  collectionId: string;
  folderId: string | null;
}

export interface SaveRequest {
  kind: "save";
  title: string;
  initialName: string;
  resolve: (value: SaveRequestTarget | null) => void;
}

export interface MoveTarget {
  collectionId: string;
  folderId: string | null;
}

export interface MoveRequest {
  kind: "move";
  title: string;
  /** Folders belonging to this subtree cannot be chosen as a destination. */
  excludeFolderId?: string;
  resolve: (value: MoveTarget | null) => void;
}

/**
 * Not a question, unlike its neighbours — it resolves when the panel is closed.
 * It lives here so the tree can open it without threading state through the
 * sidebar, and so one host still renders every dialog.
 */
export interface ExportDialogRequest {
  kind: "export";
  collectionId: string;
  resolve: () => void;
}

export type UnsavedChoice = "save" | "discard" | "cancel";

export interface UnsavedRequest {
  kind: "unsaved";
  name: string;
  resolve: (value: UnsavedChoice) => void;
}

export type DialogRequest =
  | PromptRequest
  | ConfirmRequest
  | SaveRequest
  | MoveRequest
  | UnsavedRequest
  | ExportDialogRequest;

interface DialogState {
  current: DialogRequest | null;
  open: (request: DialogRequest) => void;
  close: () => void;
}

export const useDialogStore = create<DialogState>((set) => ({
  current: null,
  open: (request) => set({ current: request }),
  close: () => set({ current: null }),
}));

function ask<T>(build: (resolve: (value: T) => void) => DialogRequest): Promise<T> {
  return new Promise<T>((resolve) => {
    useDialogStore.getState().open(
      build((value) => {
        useDialogStore.getState().close();
        resolve(value);
      }),
    );
  });
}

export function promptForName(options: {
  title: string;
  label?: string;
  initialValue?: string;
  confirmLabel?: string;
  placeholder?: string;
}): Promise<string | null> {
  return ask<string | null>((resolve) => ({
    kind: "prompt",
    title: options.title,
    label: options.label ?? "Name",
    initialValue: options.initialValue ?? "",
    confirmLabel: options.confirmLabel ?? "Create",
    placeholder: options.placeholder,
    resolve,
  }));
}

export function confirmAction(options: {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return ask<boolean>((resolve) => ({
    kind: "confirm",
    title: options.title,
    message: options.message,
    detail: options.detail,
    confirmLabel: options.confirmLabel ?? "Delete",
    danger: options.danger ?? true,
    resolve,
  }));
}

export function askWhereToSave(options: {
  title?: string;
  initialName: string;
}): Promise<SaveRequestTarget | null> {
  return ask<SaveRequestTarget | null>((resolve) => ({
    kind: "save",
    title: options.title ?? "Save Request",
    initialName: options.initialName,
    resolve,
  }));
}

export function askWhereToMove(options: {
  title?: string;
  excludeFolderId?: string;
}): Promise<MoveTarget | null> {
  return ask<MoveTarget | null>((resolve) => ({
    kind: "move",
    title: options.title ?? "Move To",
    excludeFolderId: options.excludeFolderId,
    resolve,
  }));
}

export function askAboutUnsavedChanges(name: string): Promise<UnsavedChoice> {
  return ask<UnsavedChoice>((resolve) => ({ kind: "unsaved", name, resolve }));
}

export function openExport(collectionId: string): Promise<void> {
  return ask<void>((resolve) => ({ kind: "export", collectionId, resolve }));
}
