//! Offline semantic indexing API for an embedding host. No network or model execution.
//! Resource identity and permission to use a model are independent checks.
pub mod semantic_cache;
pub mod semantic_resource_attestation;
pub mod semantic_resource_files;
pub mod semantic_resource_manifest;
pub mod semantic_search_status;

use semantic_cache::{
    CacheError, EmbeddingNamespace, RankedWork, SemanticCache, SemanticVector, VectorError,
};
use semantic_resource_attestation::{attest_catalogue, CatalogueDescriptor, CatalogueIssue};
use semantic_resource_files::{verify_files, FileError, SuppliedFile};
use semantic_resource_manifest::{LicenseStatus, Manifest, Resource, Role};
use sha2::{Digest, Sha256};
use std::{io::Read, num::NonZeroU64, path::Path};

/// ipsilondev/mobileclip2-s2-onnx. Pin both encoders and all tokenizer inputs.
pub const REVISION: &str = "1692320739e73440d13e6057a99904176c9d41b0";
pub const RESOURCES: [Resource<'static>; 5] = [
    Resource {
        role: Role::Vision,
        revision: REVISION,
        bytes: 143044797,
        sha256: "a841f72c5a5085748bbe271a1d5718aba877822a15cba865bdbd0d37036b849e",
        embedding_dim: Some(512),
    },
    Resource {
        role: Role::Text,
        revision: REVISION,
        bytes: 254053669,
        sha256: "622f10372bca71b5017f2efc5f8c2886610a2592b636de8984d717f03213f031",
        embedding_dim: Some(512),
    },
    Resource {
        role: Role::Vocab,
        revision: REVISION,
        bytes: 862328,
        sha256: "5047b556ce86ccaf6aa22b3ffccfc52d391ea4accdab9c2f2407da5b742d4363",
        embedding_dim: None,
    },
    Resource {
        role: Role::Merges,
        revision: REVISION,
        bytes: 524657,
        sha256: "f526393189112391ce6f9795d4695f704121ce452c3aad1f5335cc41337eba85",
        embedding_dim: None,
    },
    Resource {
        role: Role::TokenizerConfig,
        revision: REVISION,
        bytes: 228,
        sha256: "da0ad0d7a1771c81adf72b99abd319871542a4fea081ebeb78cc172fc46f3e01",
        embedding_dim: None,
    },
];

#[derive(Debug)]
pub enum IndexError {
    Catalogue(Vec<CatalogueIssue>),
    Files(FileError),
    Cache(CacheError),
    Vector(VectorError),
    Incomplete,
}

/// The caller supplies descriptors from its verified catalogue, never a plugin's self-report.
pub struct VerifiedIndex {
    cache: SemanticCache,
    namespace: EmbeddingNamespace,
}

impl VerifiedIndex {
    pub fn open<'a, 'b, R: Read>(
        cache: &Path,
        approval: LicenseStatus<'_>,
        descriptor: impl FnMut(Role) -> Option<CatalogueDescriptor<'a>>,
        files: impl FnOnce() -> Vec<SuppliedFile<'b, R>>,
        budget: NonZeroU64,
    ) -> Result<Self, IndexError> {
        let manifest = Manifest::validate(RESOURCES, approval)
            .map_err(|e| IndexError::Files(FileError::Manifest(e)))?;
        let issues = attest_catalogue(&manifest, approval, descriptor);
        if !issues.is_empty() {
            return Err(IndexError::Catalogue(issues));
        }
        verify_files(RESOURCES, approval, budget, files).map_err(IndexError::Files)?;
        let mut identity = Sha256::new();
        identity.update(REVISION);
        for resource in RESOURCES {
            identity.update(resource.sha256);
        }
        let namespace =
            EmbeddingNamespace::new(identity.finalize().into(), 1, manifest.embedding_dim())
                .map_err(IndexError::Vector)?;
        Ok(Self {
            namespace,
            cache: SemanticCache::open(cache).map_err(IndexError::Cache)?,
        })
    }

    /// Cache an embedding by the exact source bytes, never a mutable filename.
    pub fn record(&mut self, image: &[u8], embedding: &[f32]) -> Result<(), IndexError> {
        let vector = SemanticVector::new(self.namespace, embedding).map_err(IndexError::Vector)?;
        self.cache
            .put_batch(self.namespace, &[(Sha256::digest(image).into(), &vector)])
            .map_err(IndexError::Cache)
    }

    /// Use the current eligible library work IDs and hashes. Never silently rank a partial index.
    pub fn search<'a>(
        &self,
        text: &[f32],
        works: &[(&'a str, [u8; 32])],
        take: usize,
    ) -> Result<Vec<RankedWork<'a>>, IndexError> {
        let query = SemanticVector::new(self.namespace, text).map_err(IndexError::Vector)?;
        let mut seen = std::collections::HashSet::with_capacity(works.len());
        let mut top = semantic_cache::TopRankedWorks::new(&query, take.min(works.len()));
        for batch in works.chunks(semantic_cache::MAX_BATCH_VECTORS) {
            let hashes: Vec<_> = batch.iter().map(|(_, hash)| *hash).collect();
            let vectors = self
                .cache
                .fetch_many(self.namespace, &hashes)
                .map_err(IndexError::Cache)?;
            for ((id, _), vector) in batch.iter().zip(vectors) {
                if !seen.insert(*id) {
                    return Err(IndexError::Cache(CacheError::DuplicateWorkId));
                }
                top.push(id, &vector.ok_or(IndexError::Incomplete)?)
                    .map_err(IndexError::Vector)?;
            }
        }
        Ok(top.finish())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cannot_open_without_approval_or_trusted_catalogue() {
        for approval in [
            LicenseStatus::Unapproved,
            LicenseStatus::Approved { revision: REVISION },
        ] {
            let result = VerifiedIndex::open::<&[u8]>(
                Path::new("unused"),
                approval,
                |_| None,
                || panic!("no file may be opened"),
                NonZeroU64::MAX,
            );
            assert!(matches!(
                result,
                Err(IndexError::Files(_) | IndexError::Catalogue(_))
            ));
        }
    }

    #[test]
    fn rank_only_current_images_and_reject_missing_entries() {
        let dir = tempfile::tempdir().unwrap();
        let mut index = VerifiedIndex {
            cache: SemanticCache::open(&dir.path().join("cache.db")).unwrap(),
            namespace: EmbeddingNamespace::new([1; 32], 1, 2).unwrap(),
        };
        let works = [
            ("a", Sha256::digest(b"A").into()),
            ("b", Sha256::digest(b"B").into()),
        ];
        index.record(b"A", &[0., 1.]).unwrap();
        assert!(matches!(
            index.search(&[1., 0.], &works, 1),
            Err(IndexError::Incomplete)
        ));
        index.record(b"B", &[1., 0.]).unwrap();
        assert_eq!(index.search(&[1., 0.], &works, 1).unwrap()[0].work_id, "b");
    }
}
