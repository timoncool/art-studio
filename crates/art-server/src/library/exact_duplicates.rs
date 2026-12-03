//! Groups library works whose verified full-content digests match.

use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct ExactDuplicateCandidate<'a> {
    /// Identifies the caller's filtered scope. Only candidates within a scope can match.
    pub(crate) namespace: &'a str,
    /// Stable library work identifier.
    pub(crate) work_id: &'a str,
    /// Canonical digest of the full content, verified by the caller.
    pub(crate) digest: Option<&'a str>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ExactDuplicateGroup<'a> {
    pub(crate) namespace: &'a str,
    pub(crate) digest: &'a str,
    pub(crate) work_ids: Vec<&'a str>,
}

/// Returns groups ordered by namespace and digest, with distinct IDs in ascending order.
pub(crate) fn group_exact_duplicates<'a>(
    candidates: impl IntoIterator<Item = ExactDuplicateCandidate<'a>>,
) -> Vec<ExactDuplicateGroup<'a>> {
    let mut groups = BTreeMap::<_, BTreeSet<_>>::new();
    for candidate in candidates {
        if let Some(digest) = candidate.digest {
            groups
                .entry((candidate.namespace, digest))
                .or_default()
                .insert(candidate.work_id);
        }
    }

    groups
        .into_iter()
        .filter(|(_, work_ids)| work_ids.len() > 1)
        .map(|((namespace, digest), work_ids)| ExactDuplicateGroup {
            namespace,
            digest,
            work_ids: work_ids.into_iter().collect(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate<'a>(
        namespace: &'a str,
        work_id: &'a str,
        digest: Option<&'a str>,
    ) -> ExactDuplicateCandidate<'a> {
        ExactDuplicateCandidate {
            namespace,
            work_id,
            digest,
        }
    }

    #[test]
    fn groups_distinct_works_once_in_deterministic_order() {
        let candidates = [
            ("archive", "w6", Some("a")),
            ("active", "w3", Some("b")),
            ("active", "w2", Some("a")),
            ("archive", "w5", Some("a")),
            ("active", "w4", Some("b")),
            ("active", "w1", Some("a")),
            ("active", "w2", Some("a")),
        ];
        let as_candidate = |(namespace, work_id, digest)| candidate(namespace, work_id, digest);
        let expected = [
            ExactDuplicateGroup {
                namespace: "active",
                digest: "a",
                work_ids: vec!["w1", "w2"],
            },
            ExactDuplicateGroup {
                namespace: "active",
                digest: "b",
                work_ids: vec!["w3", "w4"],
            },
            ExactDuplicateGroup {
                namespace: "archive",
                digest: "a",
                work_ids: vec!["w5", "w6"],
            },
        ];

        assert_eq!(
            group_exact_duplicates(candidates.into_iter().map(as_candidate)),
            expected
        );
        assert_eq!(
            group_exact_duplicates(candidates.into_iter().rev().map(as_candidate)),
            expected
        );
    }

    #[test]
    fn omits_missing_digests_singletons_and_matches_across_namespaces() {
        let candidates = [
            candidate("active", "w1", None),
            candidate("active", "w2", None),
            candidate("active", "w3", Some("solo")),
            candidate("active", "w3", Some("solo")),
            candidate("active", "w4", Some("shared")),
            candidate("archive", "w5", Some("shared")),
            candidate("archive", "w6", Some("unique")),
        ];

        assert!(group_exact_duplicates(candidates).is_empty());
    }
}
