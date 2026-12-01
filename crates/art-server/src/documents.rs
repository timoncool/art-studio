//! The documents of the canvas: layers, history and their files, kept with the project.

mod ora;
#[cfg(test)]
mod tests;

#[cfg_attr(not(test), expect(unused_imports, reason = "wired by art-doc-store"))]
pub(crate) use ora::{CompositeOp, Ora, OraError, OraLayer, OraNode, OraStack, masked, read, write};
