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
  | "aiAssistant"
  | "cloudSync"
  | "teamWorkspaces";

interface CapabilityInfo {
  /** Shown wherever the feature is named. */
  label: string;
  minimumPlan: Plan;
  /** False while the feature does not exist yet. */
  implemented: boolean;
  /** Which phase builds it, for the honest "not yet" message. */
  note?: string;
}

const PLAN_RANK: Record<Plan, number> = { free: 0, pro: 1, team: 2 };

export const PLAN_LABELS: Record<Plan, string> = {
  free: "Free",
  pro: "Pro",
  team: "Team",
};

export const CAPABILITIES: Record<Capability, CapabilityInfo> = {
  sendRequests: { label: "Send requests", minimumPlan: "free", implemented: true },
  collections: { label: "Collections and folders", minimumPlan: "free", implemented: true },
  environments: { label: "Environments and variables", minimumPlan: "free", implemented: true },
  history: { label: "Request history", minimumPlan: "free", implemented: true },
  importFiles: {
    label: "Import Postman, OpenAPI and cURL",
    minimumPlan: "free",
    implemented: true,
  },
  generateCode: { label: "Generate code", minimumPlan: "free", implemented: true },
  importCode: { label: "Import from code", minimumPlan: "free", implemented: true },
  localSecrets: {
    label: "Secrets in the system credential store",
    minimumPlan: "free",
    implemented: true,
  },

  collectionRunner: { label: "Collection runner", minimumPlan: "free", implemented: true },
  testAutomation: {
    label: "Assertions and captures",
    minimumPlan: "free",
    implemented: true,
  },
  apiDocumentation: {
    label: "Generated documentation",
    minimumPlan: "free",
    implemented: true,
  },
  exportCollections: { label: "Export collections", minimumPlan: "free", implemented: true },

  aiAssistant: {
    label: "AI assistant",
    minimumPlan: "pro",
    implemented: false,
    note: "Not built yet.",
  },
  cloudSync: {
    label: "Cloud sync",
    minimumPlan: "pro",
    implemented: false,
    note: "Not built yet — needs an account, which the app does not have.",
  },
  teamWorkspaces: {
    label: "Team workspaces",
    minimumPlan: "team",
    implemented: false,
    note: "Not built yet — needs an account, which the app does not have.",
  },
};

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
