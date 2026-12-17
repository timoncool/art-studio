//! Checks the total declared resource size and verifies the supplied bytes for each role.

use std::{
    collections::BTreeMap,
    io::{self, Read},
    num::NonZeroU64,
};

use sha2::{Digest, Sha256};

use super::semantic_resource_manifest::{LicenseStatus, Manifest, ManifestError, Resource, Role};

const FILES: [(Role, &str); 5] = [
    (Role::Vision, "vision_model.onnx"),
    (Role::Text, "text_model.onnx"),
    (Role::Vocab, "vocab.json"),
    (Role::Merges, "merges.txt"),
    (Role::TokenizerConfig, "tokenizer_config.json"),
];

pub struct SuppliedFile<'a, R> {
    pub filename: &'a str,
    pub reader: R,
}

#[derive(Debug)]
pub enum FileError {
    Manifest(ManifestError),
    TotalSizeOverflow,
    BudgetExceeded { total_bytes: u64, budget_bytes: u64 },
    UnknownFilename,
    DuplicateRole(Role),
    MissingRole(Role),
    Read { role: Role, source: io::Error },
    Truncated { role: Role, actual_bytes: u64 },
    Oversized(Role),
    DigestMismatch(Role),
}

/// Validates the candidate metadata and byte budget for each call before opening streams.
pub fn verify_files<'metadata, 'file, R: Read, I: IntoIterator<Item = SuppliedFile<'file, R>>>(
    resources: impl IntoIterator<Item = Resource<'metadata>>,
    license: LicenseStatus<'metadata>,
    budget: NonZeroU64,
    supply_files: impl FnOnce() -> I,
) -> Result<(), FileError> {
    let manifest = Manifest::validate(resources, license).map_err(FileError::Manifest)?;
    let total_bytes = FILES.iter().try_fold(0u64, |total, (role, _)| {
        total
            .checked_add(manifest.resource(*role).bytes)
            .ok_or(FileError::TotalSizeOverflow)
    })?;
    if total_bytes > budget.get() {
        return Err(FileError::BudgetExceeded {
            total_bytes,
            budget_bytes: budget.get(),
        });
    }

    let mut readers = BTreeMap::new();
    for file in supply_files() {
        let Some((role, _)) = FILES.iter().find(|(_, name)| *name == file.filename) else {
            return Err(FileError::UnknownFilename);
        };
        if readers.insert(*role, file.reader).is_some() {
            return Err(FileError::DuplicateRole(*role));
        }
    }

    for (role, _) in FILES {
        if !readers.contains_key(&role) {
            return Err(FileError::MissingRole(role));
        }
    }
    for (role, mut reader) in readers {
        verify_file(manifest.resource(role), &mut reader)?;
    }
    Ok(())
}

fn verify_file(resource: &Resource<'_>, reader: &mut impl Read) -> Result<(), FileError> {
    let role = resource.role;
    let mut digest = Sha256::new();
    let mut buffer = [0; 8192];
    let mut bounded = reader.take(resource.bytes);
    let mut actual_bytes = 0;
    loop {
        let count = read_retry(&mut bounded, &mut buffer)
            .map_err(|source| FileError::Read { role, source })?;
        if count == 0 {
            break;
        }
        actual_bytes += count as u64;
        digest.update(&buffer[..count]);
    }

    if actual_bytes != resource.bytes {
        return Err(FileError::Truncated { role, actual_bytes });
    }
    // Probe separately to keep the bound valid even when the expected size is u64::MAX.
    if read_retry(reader, &mut buffer[..1]).map_err(|source| FileError::Read { role, source })? != 0
    {
        return Err(FileError::Oversized(role));
    }

    let sha256: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if sha256 != resource.sha256 {
        return Err(FileError::DigestMismatch(role));
    }
    Ok(())
}

fn read_retry(reader: &mut impl Read, buffer: &mut [u8]) -> io::Result<usize> {
    loop {
        match reader.read(buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, io::Cursor};

    use super::*;

    const REVISION: &str = "0123456789abcdef0123456789abcdef01234567";
    const OTHER: &str = "abcdef0123456789abcdef0123456789abcdef01";
    const APPROVED: LicenseStatus<'static> = LicenseStatus::Approved { revision: REVISION };
    const CONTENT: &[u8] = b"abc";
    const DIGEST: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    const EXACT_BUDGET: NonZeroU64 = NonZeroU64::new((FILES.len() * CONTENT.len()) as u64).unwrap();

    fn resources() -> [Resource<'static>; 5] {
        FILES.map(|(role, _)| Resource {
            role,
            revision: REVISION,
            bytes: CONTENT.len() as u64,
            sha256: DIGEST,
            embedding_dim: matches!(role, Role::Vision | Role::Text).then_some(512),
        })
    }

    fn supplied() -> [SuppliedFile<'static, &'static [u8]>; 5] {
        FILES.map(|(_, filename)| SuppliedFile {
            filename,
            reader: CONTENT,
        })
    }

    #[test]
    fn verifies_all_resources_at_exact_budget_in_any_order() {
        let mut files = supplied();
        files.reverse();
        verify_files(resources(), APPROVED, EXACT_BUDGET, || files).unwrap();
    }

    #[test]
    fn rejects_one_byte_over_budget_without_opening_streams() {
        let budget = NonZeroU64::new(EXACT_BUDGET.get() - 1).unwrap();
        let result = verify_files(
            resources(),
            APPROVED,
            budget,
            || -> [SuppliedFile<'_, &[u8]>; 5] {
                panic!("over-budget manifest must not open streams")
            },
        );
        assert!(matches!(
            result,
            Err(FileError::BudgetExceeded {
                total_bytes: 15,
                budget_bytes: 14,
            })
        ));
    }

    #[test]
    fn rejects_total_size_overflow_without_opening_streams() {
        let mut entries = resources();
        entries[0].bytes = u64::MAX;
        let result = verify_files(
            entries,
            APPROVED,
            NonZeroU64::MAX,
            || -> [SuppliedFile<'_, &[u8]>; 5] { panic!("overflow must not open streams") },
        );
        assert!(matches!(result, Err(FileError::TotalSizeOverflow)));
    }

    #[test]
    fn rejects_changed_encoder_revision_before_opening_again() {
        let mut entries = resources();
        verify_files(entries, APPROVED, EXACT_BUDGET, supplied).unwrap();
        entries[1].revision = OTHER;

        let result = verify_files(
            entries,
            APPROVED,
            EXACT_BUDGET,
            || -> [SuppliedFile<'_, &[u8]>; 5] { panic!("mixed revisions must not open streams") },
        );
        assert!(matches!(
            result,
            Err(FileError::Manifest(ManifestError::RevisionMismatch(
                Role::Text
            )))
        ));
    }

    #[test]
    fn rejects_changed_encoder_dimension_before_opening_again() {
        let mut entries = resources();
        verify_files(entries, APPROVED, EXACT_BUDGET, supplied).unwrap();
        entries[1].embedding_dim = Some(1024);

        let result = verify_files(
            entries,
            APPROVED,
            EXACT_BUDGET,
            || -> [SuppliedFile<'_, &[u8]>; 5] { panic!("mixed dimensions must not open streams") },
        );
        assert!(matches!(
            result,
            Err(FileError::Manifest(
                ManifestError::EmbeddingDimensionMismatch
            ))
        ));
    }

    #[test]
    fn rejects_unknown_name_before_reading() {
        struct Unreadable;
        impl Read for Unreadable {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                panic!("invalid file set must not be read");
            }
        }

        for filename in ["../vision_model.onnx", "vision_model.ONNX", "other.json"] {
            assert!(matches!(
                verify_files(resources(), APPROVED, EXACT_BUDGET, || [
                    SuppliedFile {
                        filename: "vision_model.onnx",
                        reader: Unreadable
                    },
                    SuppliedFile {
                        filename,
                        reader: Unreadable
                    },
                ]),
                Err(FileError::UnknownFilename)
            ));
        }
    }

    #[test]
    fn rejects_duplicate_or_missing_role() {
        for (role, name) in FILES {
            assert!(matches!(
                verify_files(resources(), APPROVED, EXACT_BUDGET, || supplied().into_iter().filter(|file| file.filename != name)),
                Err(FileError::MissingRole(got)) if got == role
            ));
            assert!(matches!(
                verify_files(resources(), APPROVED, EXACT_BUDGET, || supplied().into_iter().chain([SuppliedFile { filename: name, reader: CONTENT }])),
                Err(FileError::DuplicateRole(got)) if got == role
            ));
        }
    }

    #[test]
    fn rejects_truncated_and_same_length_modified_content_for_each_role() {
        for (index, (role, _)) in FILES.into_iter().enumerate() {
            let mut files = supplied();
            files[index].reader = b"ab";
            assert!(matches!(
                verify_files(resources(), APPROVED, EXACT_BUDGET, || files),
                Err(FileError::Truncated { role: got, actual_bytes: 2 }) if got == role
            ));

            let mut files = supplied();
            files[index].reader = b"abd";
            assert!(matches!(
                verify_files(resources(), APPROVED, EXACT_BUDGET, || files),
                Err(FileError::DigestMismatch(got)) if got == role
            ));
        }
    }

    #[test]
    fn reads_at_most_one_extra_byte() {
        struct Counting<'a> {
            content: Cursor<&'a [u8]>,
            bytes_read: &'a Cell<usize>,
        }

        impl Read for Counting<'_> {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                let count = self.content.read(buffer)?;
                self.bytes_read.set(self.bytes_read.get() + count);
                Ok(count)
            }
        }

        let bytes_read = Cell::new(0);
        let payload = [0; 128];
        let files = FILES.map(|(_, filename)| SuppliedFile {
            filename,
            reader: Counting {
                content: Cursor::new(&payload),
                bytes_read: &bytes_read,
            },
        });
        assert!(matches!(
            verify_files(resources(), APPROVED, EXACT_BUDGET, || files),
            Err(FileError::Oversized(Role::Vision))
        ));
        assert_eq!(bytes_read.get(), CONTENT.len() + 1);
    }

    #[test]
    fn propagates_read_error_instead_of_treating_it_as_eof() {
        struct Failing;
        impl Read for Failing {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::from(io::ErrorKind::UnexpectedEof))
            }
        }
        let files = FILES.map(|(_, filename)| SuppliedFile {
            filename,
            reader: Failing,
        });
        assert!(matches!(
            verify_files(resources(), APPROVED, EXACT_BUDGET, || files),
            Err(FileError::Read { role: Role::Vision, source }) if source.kind() == io::ErrorKind::UnexpectedEof
        ));
    }
}
