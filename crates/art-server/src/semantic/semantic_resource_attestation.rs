//! Compares a checked semantic manifest with the current catalogue's recorded facts.

use super::semantic_resource_manifest::{LicenseStatus, Manifest, Role};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CatalogueDescriptor<'a> {
    pub revision: &'a str,
    pub bytes: u64,
    pub sha256: &'a str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CatalogueIssue {
    ApprovalMissing,
    ApprovalRevisionMismatch,
    ResourceMissing(Role),
    RevisionMismatch(Role),
    ByteCountMismatch {
        role: Role,
        expected: u64,
        recorded: u64,
    },
    DigestMismatch(Role),
}

/// Uses only descriptors of the selected components from the catalogue in use, excluding earlier pins.
/// The caller supplies the upstream revision and its independent approval.
pub fn attest_catalogue<'a>(
    manifest: &Manifest<'_>,
    approval: LicenseStatus<'_>,
    mut descriptor_for: impl FnMut(Role) -> Option<CatalogueDescriptor<'a>>,
) -> Vec<CatalogueIssue> {
    let mut issues = Vec::new();
    match approval {
        LicenseStatus::Unapproved => issues.push(CatalogueIssue::ApprovalMissing),
        LicenseStatus::Approved { revision } if revision != manifest.revision() => {
            issues.push(CatalogueIssue::ApprovalRevisionMismatch);
        }
        LicenseStatus::Approved { .. } => {}
    }

    for role in Role::ALL {
        let Some(recorded) = descriptor_for(role) else {
            issues.push(CatalogueIssue::ResourceMissing(role));
            continue;
        };
        let expected = manifest.resource(role);
        if recorded.revision != expected.revision {
            issues.push(CatalogueIssue::RevisionMismatch(role));
        }
        if recorded.bytes != expected.bytes {
            issues.push(CatalogueIssue::ByteCountMismatch {
                role,
                expected: expected.bytes,
                recorded: recorded.bytes,
            });
        }
        if recorded.sha256 != expected.sha256 {
            issues.push(CatalogueIssue::DigestMismatch(role));
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::super::semantic_resource_manifest::Resource;
    use super::*;

    const REVISION: &str = "0123456789abcdef0123456789abcdef01234567";
    const OTHER_REVISION: &str = "abcdef0123456789abcdef0123456789abcdef01";
    const DIGEST: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const OTHER_DIGEST: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    const APPROVED: LicenseStatus<'static> = LicenseStatus::Approved { revision: REVISION };
    const EXPECTED: CatalogueDescriptor<'static> = CatalogueDescriptor {
        revision: REVISION,
        bytes: 3,
        sha256: DIGEST,
    };

    fn manifest() -> Manifest<'static> {
        Manifest::validate(
            Role::ALL.map(|role| Resource {
                role,
                revision: EXPECTED.revision,
                bytes: EXPECTED.bytes,
                sha256: EXPECTED.sha256,
                embedding_dim: matches!(role, Role::Vision | Role::Text).then_some(512),
            }),
            APPROVED,
        )
        .unwrap()
    }

    #[test]
    fn exact_current_descriptors_attest() {
        assert!(attest_catalogue(&manifest(), APPROVED, |_| Some(EXPECTED)).is_empty());
    }

    #[test]
    fn reports_each_mismatch_for_the_affected_role() {
        let issues = attest_catalogue(
            &manifest(),
            LicenseStatus::Approved {
                revision: OTHER_REVISION,
            },
            |role| match role {
                Role::Vision => Some(CatalogueDescriptor {
                    revision: OTHER_REVISION,
                    ..EXPECTED
                }),
                Role::Text => Some(CatalogueDescriptor {
                    bytes: 5,
                    sha256: OTHER_DIGEST,
                    ..EXPECTED
                }),
                Role::Merges => None,
                _ => Some(EXPECTED),
            },
        );
        assert_eq!(
            issues,
            [
                CatalogueIssue::ApprovalRevisionMismatch,
                CatalogueIssue::RevisionMismatch(Role::Vision),
                CatalogueIssue::ByteCountMismatch {
                    role: Role::Text,
                    expected: 3,
                    recorded: 5
                },
                CatalogueIssue::DigestMismatch(Role::Text),
                CatalogueIssue::ResourceMissing(Role::Merges),
            ]
        );
    }

    #[test]
    fn lists_every_missing_component_when_the_catalogue_has_no_entries() {
        let issues = attest_catalogue(&manifest(), LicenseStatus::Unapproved, |_| None);
        assert_eq!(
            issues,
            [
                CatalogueIssue::ApprovalMissing,
                CatalogueIssue::ResourceMissing(Role::Vision),
                CatalogueIssue::ResourceMissing(Role::Text),
                CatalogueIssue::ResourceMissing(Role::Vocab),
                CatalogueIssue::ResourceMissing(Role::Merges),
                CatalogueIssue::ResourceMissing(Role::TokenizerConfig),
            ]
        );
    }
}
