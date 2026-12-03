//! Local plugin contracts.

pub(crate) mod manifest;

use std::fmt;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PluginError {
    InvalidManifest(&'static str),
}

impl fmt::Display for PluginError {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidManifest(field) => {
                write!(output, "invalid plugin manifest field: {field}")
            }
        }
    }
}

impl std::error::Error for PluginError {}
