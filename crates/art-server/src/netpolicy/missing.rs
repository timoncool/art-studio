//! The report of the mode without the network: which files the program needs that are not on the disk, so a person
//! can bring them by hand into the folders named.

use serde::Serialize;

use crate::setup::{ComponentStatus, Delivery, Requirement};

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct MissingFile {
    pub(crate) component: String,
    pub(crate) name: String,
    pub(crate) requirement: Requirement,
    /// Paths relative to the data folder, as the program looks for them.
    pub(crate) files: Vec<String>,
    /// What is still to be fetched, in bytes.
    pub(crate) bytes: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub(crate) struct OfflineReport {
    pub(crate) offline: bool,
    pub(crate) limit_kbps: u64,
    pub(crate) missing: Vec<MissingFile>,
    pub(crate) total_bytes: u64,
    /// Optional components not on the disk: not owed, only counted.
    pub(crate) optional_absent: usize,
}

/// What the components say is missing. A component the program does not fetch (the system's, the installer's) is
/// named too: without the network a person has to bring it, whoever it is for.
pub(crate) fn report(offline: bool, limit_kbps: u64, components: &[ComponentStatus]) -> OfflineReport {
    let owed = |c: &&ComponentStatus| !c.installed && c.delivery != Delivery::External && c.requirement != Requirement::Optional;
    let missing: Vec<MissingFile> = components
        .iter()
        .filter(owed)
        .map(|c| MissingFile {
            component: c.id.clone(),
            name: c.name.clone(),
            requirement: c.requirement,
            files: c.missing.clone(),
            bytes: c.size.saturating_sub(c.bytes_on_disk),
        })
        .collect();
    OfflineReport {
        offline,
        limit_kbps,
        total_bytes: missing.iter().map(|m| m.bytes).sum(),
        optional_absent: components.iter().filter(|c| !c.installed && c.requirement == Requirement::Optional && c.delivery == Delivery::Download).count(),
        missing,
    }
}
