pub(crate) fn is_pid(pid: &str) -> bool {
    !pid.is_empty() && pid.len() <= 40 && pid.chars().all(|c| c.is_ascii_alphanumeric())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_ids_keep_their_original_grammar_and_length_limits() {
        for pid in ["a", "Z9", "0123456789", "LegacyProjectABC123", &"A9".repeat(20)] {
            assert!(is_pid(pid), "{pid}");
        }
        for pid in [
            "",
            &"a".repeat(41),
            ".",
            "..",
            "../outside",
            "..\\outside",
            "/absolute",
            "C:\\outside",
            "C:relative",
            "a/b",
            "a\\b",
            "abc_def",
            "abc-def",
            "a.b",
            "a b",
            "a\n",
            "a\0b",
            "%2e%2e",
            "проект",
            "café",
        ] {
            assert!(!is_pid(pid), "{pid:?}");
        }
    }

}
