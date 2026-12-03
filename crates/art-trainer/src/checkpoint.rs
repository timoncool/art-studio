use std::collections::{btree_map::Entry, BTreeMap};
use std::fmt;
use std::fs::File;
use std::io::{self, Read, Seek};
use std::marker::PhantomData;
use std::path::Path;

use serde::de::{self, MapAccess, Visitor};
use serde::Deserialize;
use serde_json::Value;

use crate::TrainerError;

const MAX_HEADER_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CheckpointMetadata {
    pub tensor_names: Vec<String>,
    pub header_bytes: u64,
    pub metadata: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct TensorDescriptor {
    dtype: String,
    #[serde(rename = "shape")]
    _shape: Vec<u64>,
    data_offsets: [u64; 2],
}

struct UniqueObject<V>(BTreeMap<String, V>);

impl<'de, V: Deserialize<'de>> Deserialize<'de> for UniqueObject<V> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<V>(PhantomData<V>);

        impl<'de, V: Deserialize<'de>> Visitor<'de> for ObjectVisitor<V> {
            type Value = UniqueObject<V>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object with unique keys")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut entries = BTreeMap::new();
                while let Some(key) = map.next_key::<String>()? {
                    match entries.entry(key) {
                        Entry::Occupied(entry) => {
                            return Err(de::Error::custom(format_args!(
                                "duplicate key {:?}",
                                entry.key()
                            )));
                        }
                        Entry::Vacant(entry) => {
                            let value = map.next_value().map_err(|error| {
                                <A::Error as de::Error>::custom(format_args!(
                                    "invalid value for {:?}: {error}",
                                    entry.key()
                                ))
                            })?;
                            entry.insert(value);
                        }
                    }
                }
                Ok(UniqueObject(entries))
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

pub fn read_checkpoint_metadata(path: &Path) -> Result<CheckpointMetadata, TrainerError> {
    let mut file = File::open(path)
        .map_err(|error| TrainerError::io("open checkpoint", path, error))?;
    read_header(&mut file, path, None)
}

pub(crate) fn verify_open_checkpoint(file: &mut File, path: &Path) -> Result<(), TrainerError> {
    let metadata = file
        .metadata()
        .map_err(|error| TrainerError::io("inspect checkpoint", path, error))?;
    if !metadata.is_file() {
        return Err(TrainerError::InvalidCheckpoint {
            path: path.to_owned(),
            reason: "checkpoint is not a regular file".into(),
        });
    }
    file.rewind()
        .map_err(|error| TrainerError::io("rewind checkpoint", path, error))?;
    read_header(file, path, Some(metadata.len()))?;
    Ok(())
}

fn read_header(
    file: &mut File,
    path: &Path,
    file_length: Option<u64>,
) -> Result<CheckpointMetadata, TrainerError> {
    let invalid = |reason: String| TrainerError::InvalidCheckpoint {
        path: path.to_owned(),
        reason,
    };
    let mut prefix = [0; 8];
    read_header_part(file, path, &mut prefix, "read checkpoint header length")?;
    let header_bytes = u64::from_le_bytes(prefix);
    if !(1..=MAX_HEADER_BYTES).contains(&header_bytes) {
        return Err(invalid(format!(
            "header length {header_bytes} is outside 1..={MAX_HEADER_BYTES} bytes"
        )));
    }

    let mut header = vec![0; header_bytes as usize];
    read_header_part(file, path, &mut header, "read checkpoint header")?;
    let text = std::str::from_utf8(&header)
        .map_err(|error| invalid(format!("header must be UTF-8: {error}")))?;
    let UniqueObject(mut entries) = serde_json::from_str::<UniqueObject<UniqueObject<Value>>>(text)
        .map_err(|error| invalid(format!("invalid header object: {error}")))?;
    let metadata = match entries.remove("__metadata__") {
        Some(UniqueObject(fields)) => serde_json::from_value::<BTreeMap<String, String>>(
            Value::Object(fields.into_iter().collect()),
        )
        .map_err(|error| invalid(format!("__metadata__ must map strings to strings: {error}")))?,
        None => BTreeMap::new(),
    };
    if entries.is_empty() {
        return Err(invalid("header contains no tensor entries".into()));
    }
    let mut tensor_names = Vec::with_capacity(entries.len());
    let mut ranges = Vec::new();
    for (name, UniqueObject(fields)) in entries {
        let descriptor: TensorDescriptor =
            serde_json::from_value(Value::Object(fields.into_iter().collect())).map_err(|error| {
                invalid(format!("invalid tensor descriptor for {name:?}: {error}"))
            })?;
        if descriptor.dtype.trim().is_empty() {
            return Err(invalid(format!("tensor entry {name:?} has an empty dtype")));
        }
        let [start, end] = descriptor.data_offsets;
        if start > end {
            return Err(invalid(format!("tensor entry {name:?} has reversed data offsets")));
        }
        if start < end || file_length.is_some() {
            ranges.push((start, end));
        }
        tensor_names.push(name);
    }
    ranges.sort_unstable();
    for pair in ranges.windows(2) {
        let (first_start, first_end) = pair[0];
        let (second_start, second_end) = pair[1];
        if second_start < first_end {
            return Err(invalid(format!(
                "tensor ranges [{first_start}, {first_end}) and [{second_start}, {second_end}) overlap"
            )));
        }
    }
    if let Some(file_length) = file_length {
        let mut payload_bytes = 0;
        for (start, end) in ranges {
            if start != payload_bytes {
                return Err(invalid("tensor offsets do not cover the payload contiguously".into()));
            }
            payload_bytes = end;
        }
        if file_length.checked_sub(8 + header_bytes) != Some(payload_bytes) {
            return Err(invalid("file length does not match the tensor offsets".into()));
        }
    }
    Ok(CheckpointMetadata {
        tensor_names,
        header_bytes,
        metadata,
    })
}

fn read_header_part(
    file: &mut File,
    path: &Path,
    bytes: &mut [u8],
    operation: &'static str,
) -> Result<(), TrainerError> {
    file.read_exact(bytes).map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            TrainerError::InvalidCheckpoint {
                path: path.to_owned(),
                reason: format!("truncated prefix or header ({operation})"),
            }
        } else {
            TrainerError::io(operation, path, error)
        }
    })
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use tempfile::NamedTempFile;

    use super::*;

    fn fixture(length: u64, header: &[u8]) -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&length.to_le_bytes()).unwrap();
        file.write_all(header).unwrap();
        file
    }

    #[test]
    fn reads_padded_header_with_metadata_without_requiring_payload() {
        let header = br#"{"z.weight":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},
            "__metadata__":{"format":"pt","rank":"16"},
            "a.weight":{"dtype":"F32","shape":[1],"data_offsets":[4,8]}}   "#;
        let file = fixture(header.len() as u64, header);
        let result = read_checkpoint_metadata(file.path()).unwrap();
        assert_eq!(result.header_bytes, header.len() as u64);
        assert_eq!(result.tensor_names, ["a.weight", "z.weight"]);
        assert_eq!(
            result.metadata,
            BTreeMap::from([("format".into(), "pt".into()), ("rank".into(), "16".into())])
        );
    }

    #[test]
    fn reads_header_without_metadata_and_ignores_payload_bytes() {
        let header = br#"{"weight":{"dtype":"U8","shape":[4],"data_offsets":[0,4]}}"#;
        let mut file = fixture(header.len() as u64, header);
        file.write_all(&[0xff; 4]).unwrap();
        let result = read_checkpoint_metadata(file.path()).unwrap();
        assert_eq!(result.tensor_names, ["weight"]);
        assert!(result.metadata.is_empty());
    }

    #[test]
    fn refuses_truncation_and_out_of_range_lengths() {
        let mut short_prefix = NamedTempFile::new().unwrap();
        short_prefix.write_all(&[1, 0, 0]).unwrap();
        for file in [
            short_prefix,
            fixture(3, b"{}"),
            fixture(0, b""),
            fixture(MAX_HEADER_BYTES + 1, b""),
            fixture(u64::MAX, b""),
        ] {
            assert!(matches!(
                read_checkpoint_metadata(file.path()),
                Err(TrainerError::InvalidCheckpoint { .. })
            ));
        }
    }

    #[test]
    fn refuses_invalid_header_shapes_and_utf8() {
        for header in [
            &b"[]"[..],
            br#"{}"#,
            br#"{"__metadata__":{"format":"pt"}}"#,
            br#"{"weight":17}"#,
            br#"{"weight":{"dtype":"F32","shape":[],"data_offsets":[0,4]},"__metadata__":null}"#,
            br#"{"weight":{"dtype":"F32","shape":[],"data_offsets":[0,4]},"__metadata__":[]}"#,
            br#"{"weight":{"dtype":"F32","shape":[],"data_offsets":[0,4]},"__metadata__":{"rank":16}}"#,
            b"{\"\xff\":{}}",
        ] {
            let file = fixture(header.len() as u64, header);
            assert!(matches!(
                read_checkpoint_metadata(file.path()),
                Err(TrainerError::InvalidCheckpoint { .. })
            ));
        }
    }

    #[test]
    fn requires_well_formed_descriptors_without_validating_tensor_data() {
        for descriptor in [
            "{}",
            r#"{"shape":[1],"data_offsets":[0,4]}"#,
            r#"{"dtype":"F32","data_offsets":[0,4]}"#,
            r#"{"dtype":"F32","shape":[1]}"#,
            r#"{"dtype":4,"shape":[1],"data_offsets":[0,4]}"#,
            r#"{"dtype":"","shape":[1],"data_offsets":[0,4]}"#,
            r#"{"dtype":"F32","shape":[-1],"data_offsets":[0,4]}"#,
            r#"{"dtype":"F32","shape":[1],"data_offsets":[0]}"#,
            r#"{"dtype":"F32","shape":[1],"data_offsets":[4,0]}"#,
            r#"["F32",[1],[0,4]]"#,
        ] {
            let header = format!(r#"{{"weight":{descriptor}}}"#);
            let file = fixture(header.len() as u64, header.as_bytes());
            let error = read_checkpoint_metadata(file.path()).unwrap_err();
            assert!(matches!(error, TrainerError::InvalidCheckpoint { .. }));
            assert!(error.to_string().contains("weight"), "{error}");
        }
    }

    #[test]
    fn refuses_duplicate_keys_before_they_can_be_overwritten() {
        let descriptor = r#"{"dtype":"F32","shape":[1],"data_offsets":[0,4]}"#;
        for (header, key) in [
            (format!(r#"{{"weight":{{}},"wei\u0067ht":{descriptor}}}"#), "weight"),
            (format!(r#"{{"__metadata__":{{}},"__metadata__":{{}},"weight":{descriptor}}}"#), "__metadata__"),
            (format!(r#"{{"weight":{descriptor},"__metadata__":{{"name":"old","name":"new"}}}}"#), "name"),
            (r#"{"weight":{"dtype":5,"dtype":"F32","shape":[1],"data_offsets":[0,4]}}"#.into(), "dtype"),
        ] {
            let file = fixture(header.len() as u64, header.as_bytes());
            let error = read_checkpoint_metadata(file.path()).unwrap_err();
            assert!(matches!(error, TrainerError::InvalidCheckpoint { .. }));
            assert!(error.to_string().contains(&format!("duplicate key {key:?}")), "{error}");
        }
    }

    #[test]
    fn rejects_shared_and_partially_overlapping_tensor_ranges() {
        for offsets in [[0, 4], [2, 6], [3, 4]] {
            let header = format!(
                r#"{{"first":{{"dtype":"U8","shape":[4],"data_offsets":[0,4]}},"second":{{"dtype":"U8","shape":[1],"data_offsets":{offsets:?}}}}}"#
            );
            let file = fixture(header.len() as u64, header.as_bytes());
            let error = read_checkpoint_metadata(file.path()).unwrap_err();
            assert!(matches!(error, TrainerError::InvalidCheckpoint { .. }));
            assert!(error.to_string().contains("overlap"));
        }
    }

    #[test]
    fn allows_adjacent_ranges_and_ignores_empty_ranges_without_reading_weights() {
        let header = br#"{
            "later":{"dtype":"U8","shape":[2],"data_offsets":[4,6]},
            "earlier":{"dtype":"U8","shape":[4],"data_offsets":[0,4]},
            "empty":{"dtype":"U8","shape":[0],"data_offsets":[4,4]}
        }"#;
        let file = fixture(header.len() as u64, header);
        let metadata = read_checkpoint_metadata(file.path()).unwrap();
        assert_eq!(metadata.tensor_names, ["earlier", "empty", "later"]);
    }
}
