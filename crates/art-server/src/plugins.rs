//! Local plugin contracts.

pub(crate) mod manifest;
pub(crate) mod marketplace;
pub(crate) mod registry;

pub(crate) use registry::PluginService;

use std::fmt;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ContributionError {
    Plugin(PluginError),
    Disabled,
    UndeclaredContribution,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PluginError {
    InvalidManifest(&'static str),
    InvalidIndex(String),
    MarketplaceUnavailable,
    IndexedReleaseNotFound,
    NotFound,
    Conflict,
    Changed,
    Scope,
    Integrity,
    Blocked,
    Storage(String),
}

impl fmt::Display for PluginError {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidManifest(field) => {
                write!(output, "invalid plugin manifest field: {field}")
            }
            Self::InvalidIndex(detail) => {
                write!(output, "invalid plugin marketplace index: {detail}")
            }
            Self::MarketplaceUnavailable => {
                output.write_str("no validated marketplace index is cached")
            }
            Self::IndexedReleaseNotFound => {
                output.write_str("plugin release is not in the cached index")
            }
            Self::NotFound => output.write_str("plugin is not installed"),
            Self::Conflict => {
                output.write_str("a different package is installed under this plugin id")
            }
            Self::Changed => {
                output.write_str("the installed plugin package changed before approval")
            }
            Self::Scope => output.write_str("approved permissions must match the declared scopes"),
            Self::Integrity => output.write_str("plugin archive size or digest does not match"),
            Self::Blocked => output.write_str("plugin is blocked"),
            Self::Storage(detail) => write!(output, "plugin storage: {detail}"),
        }
    }
}

impl std::error::Error for PluginError {}
