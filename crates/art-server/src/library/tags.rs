use std::collections::BTreeSet;

const MAX_TAG_SCALARS: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum InvalidTag {
    Empty,
    ControlCharacter,
    TooLong,
}

pub(super) fn normalize_tags(tags: &[String]) -> Result<BTreeSet<&str>, InvalidTag> {
    let mut normalized = BTreeSet::new();
    for raw in tags {
        if raw.chars().any(char::is_control) {
            return Err(InvalidTag::ControlCharacter);
        }
        let tag = raw.trim();
        if tag.is_empty() {
            return Err(InvalidTag::Empty);
        }
        if tag.chars().take(MAX_TAG_SCALARS + 1).count() > MAX_TAG_SCALARS {
            return Err(InvalidTag::TooLong);
        }
        normalized.insert(tag);
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_unicode_whitespace_and_sorts_repeated_names_without_folding_case() {
        let tags =
            ["\u{2003}night\u{3000}", "Dawn", "night", "dawn", " Dawn "].map(str::to_owned);
        let normalized = normalize_tags(&tags).unwrap();
        assert_eq!(
            normalized.into_iter().collect::<Vec<_>>(),
            ["Dawn", "dawn", "night"]
        );
    }

    #[test]
    fn preserves_non_ascii_case_and_interior_unicode_whitespace() {
        let tags = [" É\u{2003}té ", "é\u{2003}té", "É té", "É\u{2003}té"].map(str::to_owned);
        let normalized = normalize_tags(&tags).unwrap();
        assert_eq!(
            normalized.into_iter().collect::<Vec<_>>(),
            ["É té", "É\u{2003}té", "é\u{2003}té"]
        );
    }

    #[test]
    fn rejects_empty_and_control_containing_names() {
        assert_eq!(normalize_tags(&["\u{2003}".into()]), Err(InvalidTag::Empty));
        assert_eq!(
            normalize_tags(&["a\0b".into()]),
            Err(InvalidTag::ControlCharacter)
        );
        assert_eq!(
            normalize_tags(&["tag\t".into()]),
            Err(InvalidTag::ControlCharacter)
        );
    }

    #[test]
    fn caps_identity_at_exactly_64_unicode_scalars_after_trimming() {
        let limit = "界".repeat(64);
        let tags = [format!(" {limit}\u{3000}")];
        assert_eq!(
            normalize_tags(&tags).unwrap(),
            BTreeSet::from([limit.as_str()])
        );
        assert_eq!(
            normalize_tags(&[format!("{limit}界")]),
            Err(InvalidTag::TooLong)
        );
    }
}
