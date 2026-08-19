//! Plans and capabilities.
//!
//! One table decides what each plan may do. Nothing else in the codebase asks
//! "is this Pro?" — callers ask whether a *capability* is available, so adding
//! a plan or moving a feature between plans is a change in one place.
//!
//! Two deliberate constraints:
//!
//! * **Nothing is blocked today.** Every capability the app actually ships is
//!   in [`Plan::Free`]. The entries above it name features that do not exist
//!   yet; they are here so the seam is real rather than retrofitted.
//! * **The plan lives in Rust.** A future licence check has to verify a
//!   signature somewhere the webview cannot reach, and that is here. Today it
//!   reads a stored value and defaults to Free.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    #[default]
    Free,
    Pro,
    Team,
}

impl Plan {
    pub fn as_str(self) -> &'static str {
        match self {
            Plan::Free => "free",
            Plan::Pro => "pro",
            Plan::Team => "team",
        }
    }

    pub fn parse(value: &str) -> Option<Plan> {
        match value.trim().to_ascii_lowercase().as_str() {
            "free" => Some(Plan::Free),
            "pro" => Some(Plan::Pro),
            "team" => Some(Plan::Team),
            _ => None,
        }
    }
}

/// Everything a plan can gate.
///
/// Named after what the user does, not after the screen it lives on, so a
/// feature moving between screens does not require renaming a capability.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Capability {
    // --- Shipping today, free for everyone -------------------------------
    SendRequests,
    Collections,
    Environments,
    History,
    ImportFiles,
    GenerateCode,
    ImportCode,
    LocalSecrets,
    /// Run a whole collection or folder.
    CollectionRunner,
    /// Assertions on a response, and captures from it.
    TestAutomation,
    /// Generate documentation from a collection.
    ApiDocumentation,
    /// Write a collection out as a file.
    ExportCollections,
    /// A GraphQL query with its variables.
    Graphql,
    /// Digest, and the OAuth 2.0 grants that need no browser.
    AdvancedAuth,
    /// Proxy, client certificates, cookie jar.
    NetworkOptions,
    /// Globals and a collection's own variables, under the environment.
    VariableLayers,
    /// A collection written out as a folder of files.
    FileCollections,
    /// Status, commit, pull and push on the collections folder.
    GitIntegration,
    /// One run per row of a data file.
    DataDrivenRuns,

    // --- Named, not built ------------------------------------------------
    /// Ask a model to draft or explain a request.
    AiAssistant,
    /// Sync workspaces through an account.
    CloudSync,
    /// Shared workspaces and permissions.
    TeamWorkspaces,
}

impl Capability {
    /// The plan a capability needs, and whether it exists yet.
    ///
    /// One exhaustive match, with no wildcard arm on purpose: adding a
    /// capability then fails to compile until it has been classified. The
    /// previous shape — three separate lists naming the same capabilities —
    /// drifted exactly as you would expect, and a shipped feature sat in the
    /// enum for weeks while the app reported it as not built.
    const fn spec(self) -> (Plan, bool) {
        use Capability::*;
        match self {
            SendRequests => (Plan::Free, true),
            Collections => (Plan::Free, true),
            Environments => (Plan::Free, true),
            History => (Plan::Free, true),
            ImportFiles => (Plan::Free, true),
            GenerateCode => (Plan::Free, true),
            ImportCode => (Plan::Free, true),
            LocalSecrets => (Plan::Free, true),
            CollectionRunner => (Plan::Free, true),
            TestAutomation => (Plan::Free, true),
            ApiDocumentation => (Plan::Free, true),
            ExportCollections => (Plan::Free, true),
            Graphql => (Plan::Free, true),
            AdvancedAuth => (Plan::Free, true),
            NetworkOptions => (Plan::Free, true),
            VariableLayers => (Plan::Free, true),
            FileCollections => (Plan::Free, true),
            GitIntegration => (Plan::Free, true),
            DataDrivenRuns => (Plan::Free, true),

            AiAssistant => (Plan::Pro, false),
            CloudSync => (Plan::Pro, false),
            TeamWorkspaces => (Plan::Team, false),
        }
    }

    /// The lowest plan that includes this capability.
    pub fn minimum_plan(self) -> Plan {
        self.spec().0
    }

    /// Whether the feature exists at all yet.
    ///
    /// Separate from the plan on purpose: "you need Pro" and "this is not
    /// built" are different messages, and showing the first for the second
    /// would be a lie.
    pub fn is_implemented(self) -> bool {
        self.spec().1
    }

    pub const ALL: &'static [Capability] = &[
        Capability::SendRequests,
        Capability::Collections,
        Capability::Environments,
        Capability::History,
        Capability::ImportFiles,
        Capability::GenerateCode,
        Capability::ImportCode,
        Capability::LocalSecrets,
        Capability::CollectionRunner,
        Capability::TestAutomation,
        Capability::ApiDocumentation,
        Capability::ExportCollections,
        Capability::Graphql,
        Capability::AdvancedAuth,
        Capability::NetworkOptions,
        Capability::VariableLayers,
        Capability::FileCollections,
        Capability::GitIntegration,
        Capability::DataDrivenRuns,
        Capability::AiAssistant,
        Capability::CloudSync,
        Capability::TeamWorkspaces,
    ];
}

/// How a plan was arrived at, so the UI can be honest about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LicenseSource {
    /// No licence: the default.
    None,
    /// A developer override, set through the environment.
    Developer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseState {
    pub plan: Plan,
    pub source: LicenseSource,
    /// Capabilities available under the current plan *and* actually built.
    pub available: Vec<Capability>,
    /// Named but not built yet, whatever the plan.
    pub planned: Vec<Capability>,
}

/// Reads the current plan.
///
/// `FOGO_PLAN=pro` lets development and tests exercise the gated paths without
/// a licensing server existing. It is deliberately an environment variable
/// rather than a setting: it is not a way to unlock anything, because nothing
/// is locked.
pub fn current_plan() -> (Plan, LicenseSource) {
    match std::env::var("FOGO_PLAN").ok().and_then(|v| Plan::parse(&v)) {
        Some(plan) => (plan, LicenseSource::Developer),
        None => (Plan::default(), LicenseSource::None),
    }
}

pub fn state() -> LicenseState {
    let (plan, source) = current_plan();

    LicenseState {
        plan,
        source,
        available: Capability::ALL
            .iter()
            .copied()
            .filter(|c| c.is_implemented() && plan >= c.minimum_plan())
            .collect(),
        planned: Capability::ALL
            .iter()
            .copied()
            .filter(|c| !c.is_implemented())
            .collect(),
    }
}

/// Whether the running app may use a capability.
pub fn allows(capability: Capability) -> bool {
    let (plan, _) = current_plan();
    capability.is_implemented() && plan >= capability.minimum_plan()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_are_ordered_by_what_they_include() {
        assert!(Plan::Free < Plan::Pro);
        assert!(Plan::Pro < Plan::Team);
    }

    #[test]
    fn plan_names_round_trip() {
        for plan in [Plan::Free, Plan::Pro, Plan::Team] {
            assert_eq!(Plan::parse(plan.as_str()), Some(plan));
        }
        assert_eq!(Plan::parse("PRO"), Some(Plan::Pro));
        assert_eq!(Plan::parse("enterprise"), None);
    }

    #[test]
    fn nothing_the_app_ships_today_is_gated() {
        // Every built capability must be usable on the free plan. If this
        // fails, a shipped feature has been put behind a paywall that has no
        // way to be paid.
        for capability in Capability::ALL.iter().copied().filter(|c| c.is_implemented()) {
            assert_eq!(
                capability.minimum_plan(),
                Plan::Free,
                "{capability:?} is built but not free"
            );
        }
    }

    #[test]
    fn planned_capabilities_are_not_reported_as_available() {
        let state = state();
        for capability in &state.available {
            assert!(capability.is_implemented(), "{capability:?} is not built");
        }
        assert!(state.planned.contains(&Capability::AiAssistant));
    }

    #[test]
    fn an_unbuilt_capability_is_refused_even_on_the_highest_plan() {
        // Plan alone must never make a non-existent feature look available.
        assert!(!Capability::AiAssistant.is_implemented());
        assert!(Plan::Team >= Capability::AiAssistant.minimum_plan());
        // `allows` combines both checks, so it still says no.
        assert!(!allows(Capability::AiAssistant));
    }

    /// `ALL` is the one hand-written list left, and a capability missing from
    /// it is invisible rather than broken — no compiler error, no failure,
    /// just a feature the About screen never mentions. Serialising each name
    /// and checking for duplicates catches a copy-paste; the count above
    /// catches an omission.
    #[test]
    fn every_capability_appears_in_all_exactly_once() {
        let mut names: Vec<String> = Capability::ALL
            .iter()
            .map(|c| serde_json::to_string(c).expect("a name"))
            .collect();
        let total = names.len();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), total, "a capability is listed twice in ALL");
    }

    #[test]
    fn the_features_built_since_the_first_beta_are_named() {
        // Every one of these shipped without the About screen knowing, which
        // is the whole reason this list is checked.
        for capability in [
            Capability::Graphql,
            Capability::AdvancedAuth,
            Capability::NetworkOptions,
            Capability::VariableLayers,
            Capability::FileCollections,
            Capability::GitIntegration,
            Capability::DataDrivenRuns,
        ] {
            assert!(Capability::ALL.contains(&capability), "{capability:?} is not in ALL");
            assert!(allows(capability), "{capability:?} is built, so it must be usable");
        }
    }

    #[test]
    fn shipped_capabilities_are_allowed() {
        assert!(allows(Capability::SendRequests));
        assert!(allows(Capability::Collections));
        assert!(allows(Capability::GenerateCode));
        assert!(allows(Capability::CollectionRunner));
        assert!(allows(Capability::TestAutomation));
        assert!(allows(Capability::ApiDocumentation));
        assert!(allows(Capability::ExportCollections));
    }

    #[test]
    fn every_capability_has_a_plan_and_a_build_status() {
        // A capability missing from ALL would silently never be reported.
        assert_eq!(Capability::ALL.len(), 22);
        for capability in Capability::ALL {
            let _ = capability.minimum_plan();
            let _ = capability.is_implemented();
        }
    }
}
