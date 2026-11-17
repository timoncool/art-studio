/// The numbers of a version, `1.2.3-beta` as `[1, 2, 3]`; a part that is not a number ends the version.
fn numbers(version: &str) -> Vec<u64> {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or_default()
        .split('.')
        .map_while(|part| part.parse::<u64>().ok())
        .collect()
}

/// Whether `candidate` is a later version than `current`. A version with no numbers is never later.
pub(crate) fn is_newer(candidate: &str, current: &str) -> bool {
    let (a, b) = (numbers(candidate), numbers(current));
    if a.is_empty() {
        return false;
    }
    let len = a.len().max(b.len());
    for at in 0..len {
        let (x, y) = (a.get(at).copied().unwrap_or(0), b.get(at).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}
