import { create } from "zustand";
import * as api from "../core/storage";
import type { Capability, Plan } from "../core/capabilities";
import { can } from "../core/capabilities";
import {
  applyNetworkConfig,
  emptyNetworkConfig,
  sanitizeNetwork,
  type NetworkConfig,
} from "../core/network";

/**
 * User preferences.
 *
 * Stored in the same `app_state` table as the layout, so everything that
 * survives a restart lives in one place and needs no migration when a
 * preference is added.
 */

export type ThemeChoice = "dark" | "light" | "system";
export type ReleaseChannel = "stable" | "beta";

export interface Settings {
  theme: ThemeChoice;
  /** Base interface font size in pixels. */
  fontSize: number;
  /** Monospace size used by the editors and the response viewer. */
  editorFontSize: number;
  /** Default timeout for a new request. */
  defaultTimeoutMs: number;
  /** Whether new requests follow redirects. */
  followRedirects: boolean;
  /** Rows kept per workspace before the oldest are dropped. */
  historyLimit: number;
  /** Record executions at all. */
  recordHistory: boolean;
  /**
   * How the request and response panes divide the main area. A wide screen
   * usually wants them side by side; a tall one, stacked.
   */
  splitOrientation: SplitOrientation;
  /** Where the divider sits, as a fraction of the main area. */
  splitRatio: number;
  channel: ReleaseChannel;
  /**
   * Proxy, client certificate and trust store.
   *
   * Persisted with the proxy password always blank: the real one lives in the
   * OS credential vault, and only Rust ever holds it.
   */
  network: NetworkConfig;
  /**
   * Where collections are written as folders, when none is chosen.
   *
   * Empty means wherever the platform keeps documents. Set this to the folder
   * you keep repositories in and saving a collection stops asking anything.
   */
  collectionsRoot: string;
}

export type SplitOrientation = "horizontal" | "vertical";

/** An even split: the request and its response start with equal room. */
export const DEFAULT_SPLIT = 0.5;

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  fontSize: 13,
  editorFontSize: 12.5,
  defaultTimeoutMs: 30000,
  followRedirects: true,
  historyLimit: 5000,
  recordHistory: true,
  // Stacked by default: the response is the answer to the request above it,
  // and reading down is the natural order.
  splitOrientation: "horizontal",
  splitRatio: DEFAULT_SPLIT,
  channel: "stable",
  network: emptyNetworkConfig(),
  collectionsRoot: "",
};

/** An even division — what a double-click on the divider restores. */
export const SPLIT_RANGE = { min: 0.15, max: 0.85 } as const;

export const FONT_SIZE_RANGE = { min: 11, max: 17 } as const;
export const EDITOR_FONT_SIZE_RANGE = { min: 10, max: 20 } as const;

const STATE_KEY = "settings";

interface SettingsState extends Settings {
  plan: Plan;
  loaded: boolean;
  /** Whether a proxy password is held in the vault. Never the value itself. */
  hasProxyPassword: boolean;

  /** Applies the stored settings, called once during startup. */
  hydrate: (raw: string | undefined, plan: Plan) => void;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  /**
   * Sends network settings to Rust, which rebuilds the HTTP clients.
   *
   * Only stored once Rust has accepted them, so a proxy address that is not
   * one leaves the working settings in place. Resolves to the reason it was
   * refused, or `null` when it took.
   */
  applyNetwork: (config: NetworkConfig) => Promise<string | null>;
  reset: () => void;
  allows: (capability: Capability) => boolean;
}

/**
 * Reads a stored blob defensively.
 *
 * A settings file from a newer build may hold keys this one does not know, and
 * a corrupt one must not stop the app from starting.
 */
function parse(raw: string | undefined): Partial<Settings> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Partial<Settings>) : {};
  } catch {
    return {};
  }
}

function clamp(value: unknown, fallback: number, range: { min: number; max: number }): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(range.max, Math.max(range.min, number));
}

/** Only values this build understands, each within its own bounds. */
/** The settings half of the store, without the runtime fields around it. */
function pickSettings(state: Settings): Settings {
  const keys = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];
  const out: Partial<Settings> = {};
  for (const key of keys) {
    // Reading and writing the same key, so the value type matches by
    // construction — something a loop cannot express to the compiler.
    Object.assign(out, { [key]: state[key] });
  }
  return out as Settings;
}

function sanitize(input: Partial<Settings>): Settings {
  return {
    theme: (["dark", "light", "system"] as const).includes(input.theme as ThemeChoice)
      ? (input.theme as ThemeChoice)
      : DEFAULT_SETTINGS.theme,
    fontSize: clamp(input.fontSize, DEFAULT_SETTINGS.fontSize, FONT_SIZE_RANGE),
    editorFontSize: clamp(
      input.editorFontSize,
      DEFAULT_SETTINGS.editorFontSize,
      EDITOR_FONT_SIZE_RANGE,
    ),
    defaultTimeoutMs: clamp(input.defaultTimeoutMs, DEFAULT_SETTINGS.defaultTimeoutMs, {
      min: 1000,
      max: 600000,
    }),
    followRedirects:
      typeof input.followRedirects === "boolean"
        ? input.followRedirects
        : DEFAULT_SETTINGS.followRedirects,
    historyLimit: clamp(input.historyLimit, DEFAULT_SETTINGS.historyLimit, {
      min: 100,
      max: 100000,
    }),
    recordHistory:
      typeof input.recordHistory === "boolean"
        ? input.recordHistory
        : DEFAULT_SETTINGS.recordHistory,
    splitOrientation:
      input.splitOrientation === "vertical" ? "vertical" : DEFAULT_SETTINGS.splitOrientation,
    splitRatio: clamp(input.splitRatio, DEFAULT_SPLIT, SPLIT_RANGE),
    channel: input.channel === "beta" ? "beta" : "stable",
    network: sanitizeNetwork(input.network),
    collectionsRoot:
      typeof input.collectionsRoot === "string" ? input.collectionsRoot : "",
  };
}

/** Best-effort persistence: a failed write must not block the user. */
function persist(settings: Settings) {
  api.setAppState(STATE_KEY, JSON.stringify(settings)).catch(() => {});
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_SETTINGS,
  plan: "free",
  loaded: false,
  hasProxyPassword: false,

  hydrate: (raw, plan) => {
    const settings = sanitize(parse(raw));
    set({ ...settings, plan, loaded: true });
    applyToDocument(settings);

    // The HTTP clients are built at startup with defaults; anything the user
    // configured has to be pushed across before the first request. Best
    // effort: a certificate that has since been moved must not stop Fogo from
    // starting, and the settings screen will say so when it is opened.
    applyNetworkConfig(settings.network)
      .then((status) => set({ hasProxyPassword: status.hasProxyPassword }))
      .catch(() => {});
  },

  applyNetwork: async (config) => {
    try {
      const status = await applyNetworkConfig(config);
      // Whatever is persisted must never carry the password, and the flag is
      // no longer "dirty" once the vault has it.
      const stored: NetworkConfig = {
        ...config,
        proxy: { ...config.proxy, password: "", passwordDirty: false },
      };
      set({ network: stored, hasProxyPassword: status.hasProxyPassword });
      persist(pickSettings({ ...get(), network: stored }));
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  },

  set: (key, value) => {
    set({ [key]: value } as Pick<SettingsState, typeof key>);

    // Derived from the defaults rather than listed by hand: a new setting is
    // then persisted automatically instead of being silently dropped here.
    const settings = pickSettings(get());

    applyToDocument(settings);
    persist(settings);
  },

  reset: () => {
    set({ ...DEFAULT_SETTINGS });
    applyToDocument(DEFAULT_SETTINGS);
    persist(DEFAULT_SETTINGS);
  },

  allows: (capability) => can(capability, get().plan),
}));

// ---------------------------------------------------------------------------
// Applying settings to the document
// ---------------------------------------------------------------------------

let systemThemeQuery: MediaQueryList | null = null;

/**
 * Writes the settings that the stylesheet reads.
 *
 * `tokens.css` already defines a full light palette under
 * `html[data-theme="light"]`; until now nothing ever set that attribute, so the
 * light theme existed but could not be reached.
 */
export function applyToDocument(settings: Settings) {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  root.dataset.theme = resolveTheme(settings.theme);
  // The type scale is anchored to one number the user controls; the steps
  // around it keep their relative sizes.
  root.style.setProperty("--text-md", `${settings.fontSize}px`);
  root.style.setProperty("--text-sm", `${settings.fontSize - 1}px`);
  root.style.setProperty("--text-xs", `${settings.fontSize - 2}px`);
  root.style.setProperty("--text-lg", `${settings.fontSize + 2}px`);
  root.style.setProperty("--text-xl", `${settings.fontSize + 5}px`);
  root.style.setProperty("--code-font-size", `${settings.editorFontSize}px`);

  watchSystemTheme(settings.theme);
}

function resolveTheme(choice: ThemeChoice): "dark" | "light" {
  if (choice !== "system") return choice;
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Follows the OS setting while, and only while, "system" is chosen. */
function watchSystemTheme(choice: ThemeChoice) {
  if (typeof window === "undefined" || !window.matchMedia) return;

  if (systemThemeQuery) {
    systemThemeQuery.removeEventListener("change", onSystemThemeChange);
    systemThemeQuery = null;
  }
  if (choice !== "system") return;

  systemThemeQuery = window.matchMedia("(prefers-color-scheme: light)");
  systemThemeQuery.addEventListener("change", onSystemThemeChange);
}

function onSystemThemeChange(event: MediaQueryListEvent) {
  document.documentElement.dataset.theme = event.matches ? "light" : "dark";
}

export const SETTINGS_KEY = STATE_KEY;
export { sanitize as sanitizeSettings };
