//! Metadata for a same-revision vision encoder, text encoder, and tokenizer.

use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum Role {
    Vision,
    Text,
    Vocab,
    Merges,
    TokenizerConfig,
}

impl Role {
    pub(super) const ALL: [Self; 5] = [
        Self::Vision,
        Self::Text,
        Self::Vocab,
        Self::Merges,
        Self::TokenizerConfig,
    ];

    fn is_encoder(self) -> bool {
        matches!(self, Self::Vision | Self::Text)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Resource<'a> {
    pub role: Role,
    pub revision: &'a str,
    pub bytes: u64,
    pub sha256: &'a str,
    pub embedding_dim: Option<usize>,
}

/// The caller supplies the licensing decision independently of the candidate metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LicenseStatus<'a> {
    Approved { revision: &'a str },
    Unapproved,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ManifestError {
    LicenseUnapproved,
    InvalidApprovedRevision,
    InvalidRevision(Role),
    RevisionMismatch(Role),
    TooManyResources { limit: usize },
    DuplicateRole(Role),
    MissingRole(Role),
    EmptyResource(Role),
    InvalidSha256(Role),
    InvalidEmbeddingDimension(Role),
    EmbeddingDimensionMismatch,
}

#[derive(Debug)]
pub struct Manifest<'a> {
    revision: &'a str,
    embedding_dim: usize,
    resources: BTreeMap<Role, Resource<'a>>,
}

impl<'a> Manifest<'a> {
    pub fn validate(
        resources: impl IntoIterator<Item = Resource<'a>>,
        license: LicenseStatus<'a>,
    ) -> Result<Self, ManifestError> {
        let LicenseStatus::Approved { revision } = license else {
            return Err(ManifestError::LicenseUnapproved);
        };
        if !is_lower_hex(revision, 40) {
            return Err(ManifestError::InvalidApprovedRevision);
        }

        let mut validated = BTreeMap::new();
        for (index, resource) in resources.into_iter().enumerate() {
            if index == Role::ALL.len() {
                return Err(ManifestError::TooManyResources {
                    limit: Role::ALL.len(),
                });
            }
            let role = resource.role;
            if !is_lower_hex(resource.revision, 40) {
                return Err(ManifestError::InvalidRevision(role));
            }
            if resource.revision != revision {
                return Err(ManifestError::RevisionMismatch(role));
            }
            if resource.bytes == 0 {
                return Err(ManifestError::EmptyResource(role));
            }
            if !is_lower_hex(resource.sha256, 64) {
                return Err(ManifestError::InvalidSha256(role));
            }
            match (role.is_encoder(), resource.embedding_dim) {
                (true, Some(dim)) if dim > 0 => {}
                (false, None) => {}
                _ => return Err(ManifestError::InvalidEmbeddingDimension(role)),
            }
            if validated.insert(role, resource).is_some() {
                return Err(ManifestError::DuplicateRole(role));
            }
        }

        for role in Role::ALL {
            if !validated.contains_key(&role) {
                return Err(ManifestError::MissingRole(role));
            }
        }

        let vision_dim = validated[&Role::Vision]
            .embedding_dim
            .ok_or(ManifestError::InvalidEmbeddingDimension(Role::Vision))?;
        if validated[&Role::Text].embedding_dim != Some(vision_dim) {
            return Err(ManifestError::EmbeddingDimensionMismatch);
        }

        Ok(Self {
            revision,
            embedding_dim: vision_dim,
            resources: validated,
        })
    }

    pub fn revision(&self) -> &str {
        self.revision
    }

    pub fn embedding_dim(&self) -> usize {
        self.embedding_dim
    }

    pub fn resource(&self, role: Role) -> &Resource<'a> {
        &self.resources[&role]
    }
}

fn is_lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

#[cfg(test)]
mod tests {
    use super::*;

    const REVISION: &str = "0123456789abcdef0123456789abcdef01234567";
    const OTHER: &str = "abcdef0123456789abcdef0123456789abcdef01";
    const APPROVED: LicenseStatus<'static> = LicenseStatus::Approved { revision: REVISION };
    const SHA256: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn resources() -> [Resource<'static>; 5] {
        Role::ALL.map(|role| Resource {
            role,
            revision: REVISION,
            bytes: 100,
            sha256: SHA256,
            embedding_dim: role.is_encoder().then_some(512),
        })
    }

    #[test]
    fn validates_complete_pair_in_any_order() {
        let mut entries = resources();
        entries.reverse();
        let manifest = Manifest::validate(entries, APPROVED).unwrap();
        assert_eq!(manifest.revision(), REVISION);
        assert_eq!(manifest.embedding_dim(), 512);
        for entry in entries {
            assert_eq!(manifest.resource(entry.role), &entry);
        }
    }

    #[test]
    fn rejects_missing_and_duplicate_roles() {
        let entries = resources();
        for role in Role::ALL {
            assert_eq!(
                Manifest::validate(
                    entries.into_iter().filter(|entry| entry.role != role),
                    APPROVED
                )
                .unwrap_err(),
                ManifestError::MissingRole(role)
            );
            assert_eq!(
                Manifest::validate(
                    entries
                        .into_iter()
                        .filter(|entry| entry.role == role)
                        .cycle()
                        .take(2),
                    APPROVED
                )
                .unwrap_err(),
                ManifestError::DuplicateRole(role)
            );
        }
    }

    #[test]
    fn stops_after_first_excess_entry_without_buffering_it() {
        let entries = resources();
        let mut read = 0;
        let raw = std::iter::from_fn(|| {
            let index = read;
            read += 1;
            assert!(index <= entries.len(), "must not request a seventh entry");
            Some(entries[index % entries.len()])
        });

        assert_eq!(
            Manifest::validate(raw, APPROVED).unwrap_err(),
            ManifestError::TooManyResources { limit: 5 },
        );
        assert_eq!(read, 6);
    }

    #[test]
    fn rejects_unapproved_or_malformed_approval() {
        assert_eq!(
            Manifest::validate(resources(), LicenseStatus::Unapproved).unwrap_err(),
            ManifestError::LicenseUnapproved
        );
        assert_eq!(
            Manifest::validate(resources(), LicenseStatus::Approved { revision: "main" })
                .unwrap_err(),
            ManifestError::InvalidApprovedRevision
        );
    }

    #[test]
    fn rejects_mutable_abbreviated_and_mixed_revisions() {
        for (position, role) in Role::ALL.into_iter().enumerate() {
            for revision in ["main", &REVISION[..7]] {
                let mut entries = resources();
                entries[position].revision = revision;
                assert_eq!(
                    Manifest::validate(entries, APPROVED).unwrap_err(),
                    ManifestError::InvalidRevision(role)
                );
            }
            let mut entries = resources();
            entries[position].revision = OTHER;
            assert_eq!(
                Manifest::validate(entries, APPROVED).unwrap_err(),
                ManifestError::RevisionMismatch(role)
            );
        }
    }

    #[test]
    fn rejects_invalid_digests_and_empty_files() {
        let mut entries = resources();
        entries[0].bytes = 0;
        assert_eq!(
            Manifest::validate(entries, APPROVED).unwrap_err(),
            ManifestError::EmptyResource(Role::Vision)
        );
        let uppercase = SHA256.to_uppercase();
        let non_hex = "g".repeat(64);
        for invalid in [&SHA256[..63], uppercase.as_str(), non_hex.as_str()] {
            let mut entries = resources();
            entries[2].sha256 = invalid;
            assert_eq!(
                Manifest::validate(entries, APPROVED).unwrap_err(),
                ManifestError::InvalidSha256(Role::Vocab)
            );
        }
    }

    #[test]
    fn rejects_missing_zero_and_mismatched_dimensions() {
        let mut entries = resources();
        for invalid in [None, Some(0)] {
            entries[1].embedding_dim = invalid;
            assert_eq!(
                Manifest::validate(entries, APPROVED).unwrap_err(),
                ManifestError::InvalidEmbeddingDimension(Role::Text)
            );
        }
        entries[1].embedding_dim = Some(1024);
        assert_eq!(
            Manifest::validate(entries, APPROVED).unwrap_err(),
            ManifestError::EmbeddingDimensionMismatch
        );
        entries[1].embedding_dim = Some(512);
        entries[4].embedding_dim = Some(512);
        assert_eq!(
            Manifest::validate(entries, APPROVED).unwrap_err(),
            ManifestError::InvalidEmbeddingDimension(Role::TokenizerConfig)
        );
    }
}
