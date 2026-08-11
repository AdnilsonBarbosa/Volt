import { create } from "zustand";
import type { CapturedVariable } from "../core/tests/types";

/**
 * Variables captured from responses.
 *
 * They live in memory for the session and are never written to the database.
 * That is deliberate: a captured value is usually a token, and writing tokens
 * into a file on disk in plain text is exactly what the secret store exists to
 * avoid. Log in again and the capture runs again.
 *
 * They take precedence over the environment when a `{{name}}` is resolved, so
 * a captured `token` overrides a stale one without editing anything.
 */

export interface RuntimeVariable {
  name: string;
  value: string;
  secret: boolean;
  /** When it was captured, so the panel can show the newest first. */
  capturedAt: number;
}

interface RuntimeState {
  variables: Record<string, RuntimeVariable>;
  capture: (values: CapturedVariable[]) => void;
  remove: (name: string) => void;
  clear: () => void;
}

export const useRuntimeStore = create<RuntimeState>((set) => ({
  variables: {},

  capture: (values) =>
    set((state) => {
      if (values.length === 0) return state;

      const next = { ...state.variables };
      const at = Date.now();
      for (const value of values) {
        next[value.name] = {
          name: value.name,
          value: value.value,
          // Once a name has been captured as a secret it stays one for the
          // session, even if a later rule forgets the flag.
          secret: value.secret || next[value.name]?.secret === true,
          capturedAt: at,
        };
      }
      return { variables: next };
    }),

  remove: (name) =>
    set((state) => {
      if (!(name in state.variables)) return state;
      const next = { ...state.variables };
      delete next[name];
      return { variables: next };
    }),

  clear: () => set({ variables: {} }),
}));

/** The payload the Rust side takes, or null when nothing has been captured. */
export function runtimeVariables(): RuntimeVariable[] | null {
  const entries = Object.values(useRuntimeStore.getState().variables);
  return entries.length === 0 ? null : entries;
}

/** Names in capture order, newest first — for the panel. */
export function runtimeList(variables: Record<string, RuntimeVariable>): RuntimeVariable[] {
  return Object.values(variables).sort((a, b) => b.capturedAt - a.capturedAt);
}
