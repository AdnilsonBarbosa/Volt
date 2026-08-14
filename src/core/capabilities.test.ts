import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CAPABILITIES,
  GROUP_ORDER,
  can,
  capabilitiesFor,
  capabilitiesInGroup,
  whyNot,
  type Capability,
} from "./capabilities";

const ALL = Object.keys(CAPABILITIES) as Capability[];

describe("plans", () => {
  it("gives a free plan everything the app actually ships", () => {
    // A built feature behind a paywall would be unreachable: there is nothing
    // to buy. This is the check that keeps that from happening by accident.
    for (const capability of ALL.filter((c) => CAPABILITIES[c].implemented)) {
      expect(can(capability, "free"), `${capability} should be free`).toBe(true);
    }
  });

  it("includes lower plans in higher ones", () => {
    const free = capabilitiesFor("free");
    const pro = capabilitiesFor("pro");
    const team = capabilitiesFor("team");

    for (const capability of free) expect(pro).toContain(capability);
    for (const capability of pro) expect(team).toContain(capability);
  });

  it("never reports an unbuilt feature as available, on any plan", () => {
    for (const plan of ["free", "pro", "team"] as const) {
      for (const capability of capabilitiesFor(plan)) {
        expect(CAPABILITIES[capability].implemented, `${capability} on ${plan}`).toBe(true);
      }
    }
  });
});

describe("explaining an unavailable capability", () => {
  it("says nothing when the capability is usable", () => {
    expect(whyNot("sendRequests", "free")).toBeNull();
  });

  it("says it is not built rather than telling the user to upgrade", () => {
    // Suggesting a purchase for something that does not exist would be a lie.
    const reason = whyNot("aiAssistant", "team");
    expect(reason).toMatch(/not built/i);
    expect(reason).not.toMatch(/pro|team/i);
  });

  it("uses the same wording for every unbuilt feature", () => {
    for (const capability of ALL.filter((c) => !CAPABILITIES[c].implemented)) {
      expect(whyNot(capability, "team")).toMatch(/not built/i);
    }
  });
});

describe("the table itself", () => {
  it("labels every capability", () => {
    for (const capability of ALL) {
      expect(CAPABILITIES[capability].label.length).toBeGreaterThan(3);
    }
  });

  it("gives every unbuilt capability a note explaining itself", () => {
    for (const capability of ALL.filter((c) => !CAPABILITIES[c].implemented)) {
      expect(CAPABILITIES[capability].note, capability).toBeTruthy();
    }
  });

  it("covers the features the roadmap named", () => {
    expect(ALL).toContain("aiAssistant");
    expect(ALL).toContain("cloudSync");
    expect(ALL).toContain("teamWorkspaces");
    expect(ALL).toContain("collectionRunner");
    expect(ALL).toContain("apiDocumentation");
  });

  it("puts team features above pro", () => {
    expect(CAPABILITIES.teamWorkspaces.minimumPlan).toBe("team");
    expect(can("teamWorkspaces", "pro")).toBe(false);
  });

  it("names the features built since the first beta", () => {
    // Each of these shipped while this table said nothing about it, which is
    // how the About screen came to describe an app that no longer existed.
    for (const capability of [
      "graphql",
      "advancedAuth",
      "networkOptions",
      "variableLayers",
      "fileCollections",
      "gitIntegration",
      "dataDrivenRuns",
    ] as Capability[]) {
      expect(ALL, `${capability} is missing`).toContain(capability);
      expect(can(capability, "free"), `${capability} should be usable`).toBe(true);
    }
  });
});

describe("grouping", () => {
  it("puts every capability in exactly one group, and every group in the order", () => {
    const grouped = GROUP_ORDER.flatMap(capabilitiesInGroup);
    expect([...grouped].sort()).toEqual([...ALL].sort());
    expect(grouped.length).toBe(ALL.length);
  });

  it("keeps the unbuilt features together, so nothing planned hides among the real", () => {
    const planned = capabilitiesInGroup("Planned");
    for (const capability of ALL.filter((c) => !CAPABILITIES[c].implemented)) {
      expect(planned).toContain(capability);
    }
    for (const capability of planned) {
      expect(CAPABILITIES[capability].implemented, capability).toBe(false);
    }
  });

  it("puts Planned last, because it is the part that is not there", () => {
    expect(GROUP_ORDER[GROUP_ORDER.length - 1]).toBe("Planned");
  });
});

/**
 * Rust owns the plan; this file mirrors it so the UI can render without a
 * round trip. Two tables holding one truth is exactly how the About screen
 * fell behind the app in the first place, so they are compared here rather
 * than trusted to stay in step.
 */
describe("against the Rust table", () => {
  const source = readFileSync(
    resolve(__dirname, "../../src-tauri/src/license.rs"),
    "utf8",
  );

  /** The `ALL` list in license.rs, as camelCase names. */
  const rustNames = (): string[] => {
    const block = source.slice(
      source.indexOf("pub const ALL:"),
      source.indexOf("];", source.indexOf("pub const ALL:")),
    );
    return [...block.matchAll(/Capability::(\w+)/g)]
      .map((match) => match[1])
      .map((name) => name.charAt(0).toLowerCase() + name.slice(1));
  };

  it("finds the Rust list, so the comparison below is not vacuous", () => {
    expect(rustNames().length).toBeGreaterThan(10);
  });

  it("names exactly the same capabilities on both sides", () => {
    expect([...rustNames()].sort()).toEqual([...ALL].sort());
  });

  it("agrees on which ones are not built", () => {
    // In Rust an unbuilt capability is the `false` in its spec() arm.
    const unbuiltInRust = [...source.matchAll(/^\s{12}(\w+) => \(Plan::\w+, false\),/gm)]
      .map((match) => match[1])
      .map((name) => name.charAt(0).toLowerCase() + name.slice(1));

    const unbuiltHere = ALL.filter((c) => !CAPABILITIES[c].implemented);
    expect([...unbuiltInRust].sort()).toEqual([...unbuiltHere].sort());
  });
});
