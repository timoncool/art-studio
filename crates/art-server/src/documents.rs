//! The documents of the canvas: layers, history and their files, kept with the project.

mod ora;
mod store;
#[cfg(test)]
mod tests;

pub(crate) use ora::{check_merged_png_header, OraError, MAX_ARCHIVE_BYTES, read, write};
#[cfg(test)]
pub(crate) use ora::{CompositeOp, Ora, OraLayer, OraNode, OraStack, masked};
pub(crate) use store::{
    digest, png_dimensions, read_media, read_png_file, store_media, unreferenced_media, valid_hash, CanvasDescriptor, CanvasHistory,
    DocumentError, MediaRef, Prepared, SaveReason, StepInfo, MAX_PNG_BYTES,
};
