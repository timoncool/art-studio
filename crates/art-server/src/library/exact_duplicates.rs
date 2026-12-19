//! Exact decoded-pixel duplicate groups returned by the library index.

use serde::Serialize;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ExactDuplicateCursor {
    pub(crate) project: Option<String>,
    pub(crate) digest: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct ExactDuplicateGroup {
    pub(crate) project: Option<String>,
    pub(crate) digest: String,
    pub(crate) work_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) protected_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) detector_level: Option<u8>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct ExactDuplicateGroupsPage {
    pub(crate) groups: Vec<ExactDuplicateGroup>,
    pub(crate) has_more: bool,
}

#[cfg(test)]
mod tests {
    use art_engine_api::Pixels;
    use rusqlite::params;

    use super::super::{index, tests::new_work, Library, NewWork, Query};
    use super::ExactDuplicateCursor;

    fn work(project: Option<&str>, seed: u64, width: u32, height: u32, color: u8) -> NewWork {
        let mut new = new_work("a fox in the forest", seed);
        new.project = project.map(str::to_owned);
        new.image = Pixels::filled(width, height, 3, color);
        new
    }

    #[test]
    fn exact_duplicates_prefer_favorites_then_kept_then_unrated_over_disliked() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let mut ids = (0..5)
            .map(|seed| library.add(work(None, seed, 2, 1, 7)).unwrap().id)
            .collect::<Vec<_>>();
        ids.sort();
        library.mark(&ids[0], None, Some(true)).unwrap();
        library.review(&ids[3], None, None, Some(true)).unwrap();
        library.mark(&ids[4], Some(true), None).unwrap();
        library.save_detector(&ids[0], serde_json::json!({
            "preset":"library", "nsfw":{"safe":0.0,"light":0.0,"medium":0.0,"explicit":1.0}
        })).unwrap();
        let page = library.exact_duplicate_groups(&Query { limit: 10, ..Default::default() }, None).unwrap();
        assert_eq!(page.groups.len(), 1);
        assert_eq!(page.groups[0].work_ids, [4, 3, 1, 2, 0].map(|i| ids[i].clone()));
        assert_eq!(page.groups[0].detector_level, Some(3));
        assert_eq!(page.groups[0].protected_ids, [ids[4].clone(), ids[3].clone()]);
    }

    #[test]
    fn index_groups_by_project_and_digest_before_limiting() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        for _ in 0..2 {
            for (project, color) in [(Some("b"), 7), (Some("a"), 8), (Some("a"), 7), (None, 7)] {
                library.add(work(project, 10, 2, 1, color)).unwrap();
            }
        }
        // Matching a different project's digest does not make this singleton a duplicate.
        library.add(work(Some("c"), 10, 2, 1, 7)).unwrap();

        let all = library
            .exact_duplicate_groups(
                &Query {
                    limit: 100,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert!(!all.has_more);
        assert_eq!(
            all.groups
                .iter()
                .map(|group| group.project.as_deref())
                .collect::<Vec<_>>(),
            [None, Some("a"), Some("a"), Some("b")]
        );
        assert_eq!(all.groups[0].digest, all.groups[3].digest);
        assert!(all.groups[1].digest < all.groups[2].digest);
        assert!(all
            .groups
            .iter()
            .all(|group| { group.work_ids.len() == 2 && group.work_ids[0] < group.work_ids[1] }));

        let limited = library
            .exact_duplicate_groups(
                &Query {
                    limit: 1,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(limited.groups, all.groups[..1]);
        assert!(limited.has_more);

        let project = library
            .exact_duplicate_groups(
                &Query {
                    project: Some("a".into()),
                    limit: 2,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(project.groups, all.groups[1..3]);
        assert!(!project.has_more);
    }

    #[test]
    fn cursor_seeks_across_null_and_binary_project_buckets_even_after_removal() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        for _ in 0..2 {
            for (project, color) in [(None, 7), (None, 8), (Some("a"), 7), (Some("A"), 7)] {
                library.add(work(project, 10, 2, 1, color)).unwrap();
            }
            library.add(work(Some("A"), 11, 2, 1, 9)).unwrap();
            library.add(work(Some("a"), 10, 1, 2, 7)).unwrap();
        }
        let mut query = Query {
            limit: 100,
            seed: Some(10),
            size: Query::parse_size_filter("2x1"),
            ..Default::default()
        };
        let expected = library.exact_duplicate_groups(&query, None).unwrap().groups;
        assert_eq!(
            expected
                .iter()
                .map(|group| group.project.as_deref())
                .collect::<Vec<_>>(),
            [None, None, Some("A"), Some("a")]
        );
        assert_eq!(expected[2].digest, expected[3].digest);

        query.limit = 1;
        let mut after = None;
        for (position, group) in expected.iter().enumerate() {
            let page = library
                .exact_duplicate_groups(&query, after.as_ref())
                .unwrap();
            assert_eq!(page.groups, std::slice::from_ref(group));
            assert_eq!(page.has_more, position + 1 < expected.len());
            after = Some(ExactDuplicateCursor {
                project: group.project.clone(),
                digest: group.digest.clone(),
            });
        }
        let end = library
            .exact_duplicate_groups(&query, after.as_ref())
            .unwrap();
        assert!(end.groups.is_empty());
        assert!(!end.has_more);

        let origin = &expected[2];
        {
            let guard = library.index().unwrap();
            let conn = guard.as_ref().unwrap();
            for id in &origin.work_ids {
                index::remove(conn, id).unwrap();
            }
        }
        let deleted_cursor = ExactDuplicateCursor {
            project: origin.project.clone(),
            digest: origin.digest.clone(),
        };
        let page = library
            .exact_duplicate_groups(&query, Some(&deleted_cursor))
            .unwrap();
        assert_eq!(page.groups, expected[3..]);
        assert!(!page.has_more);
    }

    #[test]
    fn applies_seed_text_and_crop_filters_before_counting_eligible_work_ids() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::new(root.path().join("data"));
        let a = library.add(work(Some("a"), 10, 2, 1, 7)).unwrap();
        let b = library.add(work(Some("a"), 10, 2, 1, 7)).unwrap();
        // Same content with a different seed matches until a seed filter is applied.
        let different_seed = library.add(work(Some("a"), 11, 2, 1, 7)).unwrap();
        // Same sample bytes with different dimensions must form a separate group.
        let different_crop = library.add(work(Some("a"), 10, 1, 2, 7)).unwrap();
        library.add(work(Some("a"), 10, 1, 2, 7)).unwrap();
        let mut different_text = work(Some("a"), 10, 2, 1, 7);
        different_text.prompt = "a heron beside a lake".into();
        library.add(different_text).unwrap();

        let mut hidden = work(Some("a"), 10, 2, 1, 7);
        hidden.purpose = Some("style_preview".into());
        library.add(hidden).unwrap();
        let removed = library.add(work(Some("a"), 10, 2, 1, 7)).unwrap();
        let old_one = library.add(work(Some("a"), 10, 2, 1, 7)).unwrap();
        let old_two = library.add(work(Some("a"), 10, 2, 1, 7)).unwrap();
        {
            let guard = library.index().unwrap();
            let conn = guard.as_ref().unwrap();
            index::remove(conn, &removed.id).unwrap();
            conn.execute(
                "UPDATE works SET exact_pixel_digest = NULL WHERE id = ?1 OR id = ?2",
                params![old_one.id, old_two.id],
            )
            .unwrap();
        }

        let unfiltered = library
            .exact_duplicate_groups(
                &Query {
                    limit: 20,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(unfiltered.groups.len(), 2);
        let group_with_seed_variant = unfiltered
            .groups
            .iter()
            .find(|group| group.work_ids.contains(&different_seed.id))
            .unwrap();
        assert_eq!(group_with_seed_variant.work_ids.len(), 4);
        assert!(!group_with_seed_variant
            .work_ids
            .contains(&different_crop.id));

        let mut expected = [a.id, b.id];
        expected.sort();
        let filtered = library
            .exact_duplicate_groups(
                &Query {
                    project: Some("a".into()),
                    seed: Some(10),
                    text: Some("fox".into()),
                    size: Query::parse_size_filter("2x1"),
                    with_purposes: true,
                    limit: 10,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(filtered.groups.len(), 1);
        assert_eq!(filtered.groups[0].work_ids, expected);
    }
}
