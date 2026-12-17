//! Readiness for semantic search using a caller-verified pair of encoders.

use super::semantic_cache::{EmbeddingNamespace, SemanticDigest};

/// Constructed by the trusted artifact verifier or from the caller's approved release metadata.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EncoderPair<'a> {
    pub namespace: EmbeddingNamespace,
    pub revision: &'a str,
    pub image_encoder: SemanticDigest,
    pub text_encoder: SemanticDigest,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnavailableReason {
    EncodersAbsent,
    EncodersMismatch,
    NamespaceMismatch,
    ScopeMismatch,
    InvalidCounts,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SemanticSearchStatus {
    Unavailable(UnavailableReason),
    Partial { indexed: usize, candidates: usize },
    Ready { candidates: usize },
}

/// Counts must refer to unique eligible works from the same authoritative scope.
pub struct IndexCoverage<'a> {
    pub scope: &'a str,
    pub namespace: EmbeddingNamespace,
    pub indexed: usize,
    pub candidates: usize,
}

pub struct SemanticSearchGate {
    status: SemanticSearchStatus,
    namespace: EmbeddingNamespace,
}

impl SemanticSearchGate {
    pub fn new(
        approved: EncoderPair<'_>,
        verified: Option<EncoderPair<'_>>,
        requested_scope: &str,
        coverage: IndexCoverage<'_>,
    ) -> Self {
        use SemanticSearchStatus::{Partial, Ready, Unavailable};
        use UnavailableReason::*;

        let status = match verified {
            None => Unavailable(EncodersAbsent),
            Some(pair) if pair != approved => Unavailable(EncodersMismatch),
            Some(_) if coverage.namespace != approved.namespace => Unavailable(NamespaceMismatch),
            Some(_) if coverage.scope != requested_scope => Unavailable(ScopeMismatch),
            Some(_) if coverage.indexed > coverage.candidates => Unavailable(InvalidCounts),
            Some(_) if coverage.indexed < coverage.candidates => Partial {
                indexed: coverage.indexed,
                candidates: coverage.candidates,
            },
            Some(_) => Ready {
                candidates: coverage.candidates,
            },
        };
        Self {
            status,
            namespace: approved.namespace,
        }
    }

    pub fn status(&self) -> SemanticSearchStatus {
        self.status
    }

    pub fn ranking_namespace(&self) -> Result<EmbeddingNamespace, SemanticSearchStatus> {
        match self.status {
            SemanticSearchStatus::Ready { .. } => Ok(self.namespace),
            status => Err(status),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approved() -> EncoderPair<'static> {
        EncoderPair {
            namespace: EmbeddingNamespace::new([1; 32], 1, 2).unwrap(),
            revision: "release-1",
            image_encoder: [2; 32],
            text_encoder: [3; 32],
        }
    }

    #[test]
    fn semantic_search_status_requires_exactly_the_approved_pair() {
        let approved = approved();
        let other_dimension = EmbeddingNamespace::new([1; 32], 1, 3).unwrap();
        for (verified, expected) in [
            (None, UnavailableReason::EncodersAbsent),
            (
                Some(EncoderPair {
                    revision: "release-2",
                    ..approved
                }),
                UnavailableReason::EncodersMismatch,
            ),
            (
                Some(EncoderPair {
                    image_encoder: [4; 32],
                    ..approved
                }),
                UnavailableReason::EncodersMismatch,
            ),
            (
                Some(EncoderPair {
                    text_encoder: [4; 32],
                    ..approved
                }),
                UnavailableReason::EncodersMismatch,
            ),
            (
                Some(EncoderPair {
                    namespace: other_dimension,
                    ..approved
                }),
                UnavailableReason::EncodersMismatch,
            ),
        ] {
            let gate = SemanticSearchGate::new(
                approved,
                verified,
                "current",
                IndexCoverage {
                    scope: "current",
                    namespace: approved.namespace,
                    indexed: 2,
                    candidates: 2,
                },
            );
            assert_eq!(gate.status(), SemanticSearchStatus::Unavailable(expected));
            assert_eq!(gate.ranking_namespace(), Err(gate.status()));
        }
    }

    #[test]
    fn semantic_search_status_uses_only_consistent_counts_in_the_current_namespace() {
        use SemanticSearchStatus::{Partial, Ready, Unavailable};
        use UnavailableReason::*;
        let approved = approved();
        let other = EmbeddingNamespace::new([1; 32], 2, 2).unwrap();
        for (namespace, indexed, candidates, expected) in [
            (other, 2, 2, Unavailable(NamespaceMismatch)),
            (approved.namespace, 3, 2, Unavailable(InvalidCounts)),
            (
                approved.namespace,
                0,
                2,
                Partial {
                    indexed: 0,
                    candidates: 2,
                },
            ),
            (
                approved.namespace,
                1,
                2,
                Partial {
                    indexed: 1,
                    candidates: 2,
                },
            ),
            (approved.namespace, 2, 2, Ready { candidates: 2 }),
            (approved.namespace, 0, 0, Ready { candidates: 0 }),
        ] {
            let gate = SemanticSearchGate::new(
                approved,
                Some(approved),
                "current",
                IndexCoverage {
                    scope: "current",
                    namespace,
                    indexed,
                    candidates,
                },
            );
            assert_eq!(gate.status(), expected);
            match expected {
                Ready { .. } => assert_eq!(gate.ranking_namespace(), Ok(approved.namespace)),
                status => assert_eq!(gate.ranking_namespace(), Err(status)),
            }
        }
    }

    #[test]
    fn semantic_search_status_rejects_coverage_from_a_different_scope() {
        let approved = approved();
        let gate = SemanticSearchGate::new(
            approved,
            Some(approved),
            "project-a",
            IndexCoverage {
                scope: "project-b",
                namespace: approved.namespace,
                indexed: 2,
                candidates: 2,
            },
        );
        let expected = SemanticSearchStatus::Unavailable(UnavailableReason::ScopeMismatch);
        assert_eq!(gate.status(), expected);
        assert_eq!(gate.ranking_namespace(), Err(expected));
    }
}
