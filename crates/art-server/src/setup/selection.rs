//! Selection slots attached to component variants in the installation catalogue.

/// The slots a downloaded component sets, so that a downloaded variant becomes the active one. Empty for a
/// component that is not a switchable variant of a model. A model set with variants names its slots here when its
/// manifest entry is added.
pub fn component_selection(id: &str) -> Vec<(&'static str, String)> {
    let _ = id;
    Vec::new()
}
