import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  applyToDocument,
  sanitizeSettings,
  useSettingsStore,
} from "./settingsStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

beforeEach(() => {
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: false });
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
});

describe("reading stored settings", () => {
  it("falls back to defaults for a missing blob", () => {
    expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it("survives a corrupt blob", () => {
    useSettingsStore.getState().hydrate("not json at all", "free");
    expect(useSettingsStore.getState().theme).toBe(DEFAULT_SETTINGS.theme);
    expect(useSettingsStore.getState().loaded).toBe(true);
  });

  it("ignores keys it does not know", () => {
    const settings = sanitizeSettings({ somethingNew: true } as never);
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });

  it("clamps a font size out of range", () => {
    expect(sanitizeSettings({ fontSize: 900 }).fontSize).toBe(17);
    expect(sanitizeSettings({ fontSize: 2 }).fontSize).toBe(11);
  });

  it("clamps a nonsensical timeout", () => {
    expect(sanitizeSettings({ defaultTimeoutMs: -5 }).defaultTimeoutMs).toBe(1000);
    expect(sanitizeSettings({ defaultTimeoutMs: 99999999 }).defaultTimeoutMs).toBe(600000);
  });

  it("rejects an unknown theme", () => {
    expect(sanitizeSettings({ theme: "neon" as never }).theme).toBe("dark");
  });

  it("rejects an unknown channel", () => {
    expect(sanitizeSettings({ channel: "nightly" as never }).channel).toBe("stable");
  });

  it("keeps values that are valid", () => {
    const settings = sanitizeSettings({
      theme: "light",
      fontSize: 15,
      historyLimit: 250,
      recordHistory: false,
    });
    expect(settings.theme).toBe("light");
    expect(settings.fontSize).toBe(15);
    expect(settings.historyLimit).toBe(250);
    expect(settings.recordHistory).toBe(false);
  });
});

describe("applying settings to the document", () => {
  it("sets the theme attribute the stylesheet reads", () => {
    applyToDocument({ ...DEFAULT_SETTINGS, theme: "light" });
    expect(document.documentElement.dataset.theme).toBe("light");

    applyToDocument({ ...DEFAULT_SETTINGS, theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("resolves the system theme to a concrete one", () => {
    // jsdom reports no match, which means dark.
    applyToDocument({ ...DEFAULT_SETTINGS, theme: "system" });
    expect(["dark", "light"]).toContain(document.documentElement.dataset.theme);
  });

  it("writes the font size variables the tokens use", () => {
    applyToDocument({ ...DEFAULT_SETTINGS, fontSize: 15 });
    const root = document.documentElement.style;
    expect(root.getPropertyValue("--text-md")).toBe("15px");
    expect(root.getPropertyValue("--text-sm")).toBe("14px");
    expect(root.getPropertyValue("--text-xs")).toBe("13px");
  });

  it("writes the editor font size", () => {
    applyToDocument({ ...DEFAULT_SETTINGS, editorFontSize: 16 });
    expect(document.documentElement.style.getPropertyValue("--code-font-size")).toBe("16px");
  });
});

describe("changing a setting", () => {
  it("takes effect on the document immediately", () => {
    useSettingsStore.getState().set("theme", "light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("keeps the other settings intact", () => {
    useSettingsStore.getState().set("fontSize", 16);
    const state = useSettingsStore.getState();
    expect(state.fontSize).toBe(16);
    expect(state.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(state.historyLimit).toBe(DEFAULT_SETTINGS.historyLimit);
  });

  it("resets everything back to the defaults", () => {
    const store = useSettingsStore.getState();
    store.set("theme", "light");
    store.set("fontSize", 17);
    store.reset();

    const state = useSettingsStore.getState();
    expect(state.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(state.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
  });
});

describe("capability checks through the store", () => {
  it("allows what the app ships", () => {
    expect(useSettingsStore.getState().allows("sendRequests")).toBe(true);
    expect(useSettingsStore.getState().allows("generateCode")).toBe(true);
  });

  it("refuses what is not built, whatever the plan", () => {
    useSettingsStore.setState({ plan: "team" });
    expect(useSettingsStore.getState().allows("aiAssistant")).toBe(false);
    expect(useSettingsStore.getState().allows("cloudSync")).toBe(false);
  });
});
