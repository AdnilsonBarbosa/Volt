/**
 * What the app may do, in one place.
 *
 * Components ask `can("aiAssistant")`, never `plan === "pro"`. That keeps the
 * decision in a single table and stops plan checks spreading through the UI,
 * where they become impossible to audit.
 *
 * The authority is Rust — `license.rs` owns the plan and the same table. This
 * mirror exists so the UI can render without a round trip per check; a
 * disagreement would only ever make the UI *more* restrictive, never less,
 * because the backend refuses independently.
 */

export type Plan = "free" | "pro" | "team";

export type Capability =
  | "sendRequests"
  | "collections"
  | "environments"
  | "history"
  | "importFiles"
  | "generateCode"
  | "importCode"
  | "localSecrets"
  | "collectionRunner"
  | "testAutomation"
  | "apiDocumentation"
  | "exportCollections"
  | "graphql"
  | "advancedAuth"
  | "networkOptions"
  | "variableLayers"
  | "fileCollections"
  | "gitIntegration"
  | "dataDrivenRuns"
  | "aiAssistant"
  | "cloudSync"
  | "teamWorkspaces";

/**
 * Where a capability belongs in the app.
 *
 * The About screen lists twenty-two of these. Ungrouped, that is a wall
 * nobody reads — and the whole point of the screen is that people do not know
 * these features are there.
 */
export type CapabilityGroup =
  | "Requests and authorization"
  | "Collections and variables"
  | "Import and export"
  | "Running and testing"
  | "Planned";

export const GROUP_ORDER: CapabilityGroup[] = [
  "Requests and authorization",
  "Collections and variables",
  "Import and export",
  "Running and testing",
  "Planned",
];

interface CapabilityInfo {
  /** Shown wherever the feature is named. */
  label: string;
  minimumPlan: Plan;
  /** False while the feature does not exist yet. */
  implemented: boolean;
  /** Which phase builds it, for the honest "not yet" message. */
  note?: string;
  group: CapabilityGroup;
}

const PLAN_RANK: Record<Plan, number> = { free: 0, pro: 1, team: 2 };

export const PLAN_LABELS: Record<Plan, string> = {
  free: "Free",
  pro: "Pro",
  team: "Team",
};

const REQUESTS = "Requests and authorization" as const;
const LIBRARY = "Collections and variables" as const;
const TRANSFER = "Import and export" as const;
const AUTOMATION = "Running and testing" as const;
const PLANNED = "Planned" as const;

export const CAPABILITIES: Record<Capability, CapabilityInfo> = {
  sendRequests: {
    label: "Send requests over HTTP/1.1 and HTTP/2",
    minimumPlan: "free",
    implemented: true,
    group: REQUESTS,
  },
  graphql: {
    label: "GraphQL queries with variables",
    minimumPlan: "free",
    implemented: true,
    group: REQUESTS,
  },
  advancedAuth: {
    label: "Digest and OAuth 2.0 authorization",
    minimumPlan: "free",
    implemented: true,
    group: REQUESTS,
  },
  networkOptions: {
    label: "Proxy, client certificates and cookies",
    minimumPlan: "free",
    implemented: true,
    group: REQUESTS,
  },
  localSecrets: {
    label: "Secrets in the system credential store",
    minimumPlan: "free",
    implemented: true,
    group: REQUESTS,
  },

  collections: {
    label: "Collections and folders",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },
  environments: {
    label: "Environments and variables",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },
  variableLayers: {
    label: "Global and collection variables",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },
  history: {
    label: "Request history",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },
  fileCollections: {
    label: "Collections stored as files",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },
  gitIntegration: {
    label: "Git: status, commit, pull and push",
    minimumPlan: "free",
    implemented: true,
    group: LIBRARY,
  },

  importFiles: {
    label: "Import Postman, OpenAPI and cURL",
    minimumPlan: "free",
    implemented: true,
    group: TRANSFER,
  },
  importCode: {
    label: "Import from code",
    minimumPlan: "free",
    implemented: true,
    group: TRANSFER,
  },
  generateCode: {
    label: "Generate code",
    minimumPlan: "free",
    implemented: true,
    group: TRANSFER,
  },
  exportCollections: {
    label: "Export collections",
    minimumPlan: "free",
    implemented: true,
    group: TRANSFER,
  },
  apiDocumentation: {
    label: "Generated documentation",
    minimumPlan: "free",
    implemented: true,
    group: TRANSFER,
  },

  collectionRunner: {
    label: "Collection runner",
    minimumPlan: "free",
    implemented: true,
    group: AUTOMATION,
  },
  dataDrivenRuns: {
    label: "Data-driven runs from CSV or JSON",
    minimumPlan: "free",
    implemented: true,
    group: AUTOMATION,
  },
  testAutomation: {
    label: "Assertions and captures",
    minimumPlan: "free",
    implemented: true,
    group: AUTOMATION,
  },

  aiAssistant: {
    label: "AI assistant",
    minimumPlan: "pro",
    implemented: false,
    note: "Not built yet.",
    group: PLANNED,
  },
  cloudSync: {
    label: "Cloud sync",
    minimumPlan: "pro",
    implemented: false,
    note: "Not built yet — needs an account, which the app does not have.",
    group: PLANNED,
  },
  teamWorkspaces: {
    label: "Team workspaces",
    minimumPlan: "team",
    implemented: false,
    note: "Not built yet — needs an account, which the app does not have.",
    group: PLANNED,
  },
};

/** The capabilities in one group, in table order. */
export function capabilitiesInGroup(group: CapabilityGroup): Capability[] {
  return (Object.keys(CAPABILITIES) as Capability[]).filter(
    (capability) => CAPABILITIES[capability].group === group,
  );
}

/**
 * Whether a capability is usable right now.
 *
 * Both conditions must hold: the plan allows it *and* it exists. Treating a
 * plan check alone as permission would advertise features that are not there.
 */
export function can(capability: Capability, plan: Plan): boolean {
  const info = CAPABILITIES[capability];
  return info.implemented && PLAN_RANK[plan] >= PLAN_RANK[info.minimumPlan];
}

/** Why a capability is unavailable, phrased for a person. */
export function whyNot(capability: Capability, plan: Plan): string | null {
  const info = CAPABILITIES[capability];
  if (can(capability, plan)) return null;

  // "Not built" comes first: telling someone to upgrade for something that
  // does not exist would be dishonest.
  if (!info.implemented) return info.note ?? "Not built yet.";
  return `Included in ${PLAN_LABELS[info.minimumPlan]}.`;
}

export function capabilitiesFor(plan: Plan): Capability[] {
  return (Object.keys(CAPABILITIES) as Capability[]).filter((c) => can(c, plan));
}
