import { describe, expect, it } from "vitest";
import { CAPABILITIES, can, capabilitiesFor, whyNot, type Capability } from "./capabilities";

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
});
