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

    // --- Named, not built ------------------------------------------------
    /// Ask a model to draft or explain a request.
    AiAssistant,
    /// Sync workspaces through an account.
    CloudSync,
    /// Shared workspaces and permissions.
    TeamWorkspaces,
}

impl Capability {
    /// The lowest plan that includes this capability.
    pub fn minimum_plan(self) -> Plan {
        match self {
            Capability::SendRequests
            | Capability::Collections
            | Capability::Environments
            | Capability::History
            | Capability::ImportFiles
            | Capability::GenerateCode
            | Capability::ImportCode
            | Capability::LocalSecrets
            | Capability::CollectionRunner
            | Capability::TestAutomation
            | Capability::ApiDocumentation
            | Capability::ExportCollections => Plan::Free,

            Capability::AiAssistant | Capability::CloudSync => Plan::Pro,

            Capability::TeamWorkspaces => Plan::Team,
        }
    }

    /// Whether the feature exists at all yet.
    ///
    /// Separate from the plan on purpose: "you need Pro" and "this is not
    /// built" are different messages, and showing the first for the second
    /// would be a lie.
    pub fn is_implemented(self) -> bool {
        matches!(
            self,
            Capability::SendRequests
                | Capability::Collections
                | Capability::Environments
                | Capability::History
                | Capability::ImportFiles
                | Capability::GenerateCode
                | Capability::ImportCode
                | Capability::LocalSecrets
                | Capability::CollectionRunner
                | Capability::TestAutomation
                | Capability::ApiDocumentation
                | Capability::ExportCollections
        )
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
/// `VOLT_PLAN=pro` lets development and tests exercise the gated paths without
/// a licensing server existing. It is deliberately an environment variable
/// rather than a setting: it is not a way to unlock anything, because nothing
/// is locked.
pub fn current_plan() -> (Plan, LicenseSource) {
    match std::env::var("VOLT_PLAN").ok().and_then(|v| Plan::parse(&v)) {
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
        assert_eq!(Capability::ALL.len(), 15);
        for capability in Capability::ALL {
            let _ = capability.minimum_plan();
            let _ = capability.is_implemented();
        }
    }
}
