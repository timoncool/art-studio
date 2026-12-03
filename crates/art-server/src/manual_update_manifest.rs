//! Verification and selection of signed manual release metadata.

use std::{collections::HashSet, fmt, marker::PhantomData};

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Url;
use serde::{de, Deserialize, Deserializer};

pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;
pub const MAX_SIGNATURE_BYTES: usize = 16 * 1024;
const RELEASE_DOWNLOAD: &str = "https://github.com/timoncool/art-studio/releases/download";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
pub enum Profile {
    #[serde(rename = "windows-portable-x86_64")]
    WindowsPortableX64,
    #[serde(rename = "linux-deb-x86_64")]
    LinuxDebX64,
    #[serde(rename = "linux-appimage-x86_64")]
    LinuxAppImageX64,
    #[serde(rename = "macos-dmg-aarch64")]
    MacDmgArm64,
}

impl Profile {
    fn file(self, version: &str) -> String {
        match self {
            Self::WindowsPortableX64 => format!("Art-Studio-{version}-portable-windows-x64.zip"),
            Self::LinuxDebX64 => format!("Art-Studio-{version}-linux-amd64-experimental.deb"),
            Self::LinuxAppImageX64 => format!("Art-Studio-{version}-linux-x86_64-experimental.AppImage"),
            Self::MacDmgArm64 => format!("Art-Studio_{version}_aarch64.dmg"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    pub file: String,
    pub url: Url,
    pub bytes: u64,
    pub sha256: String,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestError {
    InvalidMetadata(String),
    UnsupportedSchema(u32),
    ReleaseMismatch,
    PackageMismatch(Profile),
    UntrustedSignature,
}

impl fmt::Display for ManifestError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMetadata(detail) => {
                write!(formatter, "invalid manual update metadata: {detail}")
            }
            Self::UnsupportedSchema(schema) => {
                write!(formatter, "unsupported manual update schema: {schema}")
            }
            Self::ReleaseMismatch => formatter.write_str("manifest version does not match the expected release"),
            Self::PackageMismatch(profile) => {
                write!(formatter, "incorrect release asset name or URL for {profile:?}")
            }
            Self::UntrustedSignature => formatter.write_str("manual update manifest signature could not be verified"),
        }
    }
}

impl std::error::Error for ManifestError {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    version: String,
    packages: Vec<JsonObject<Record>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    profile: Profile,
    file: String,
    url: String,
    bytes: u64,
    sha256: String,
    signature: String,
}

// Serde's struct derive also accepts positional arrays; signed metadata uses objects only.
struct JsonObject<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for JsonObject<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> de::Visitor<'de> for ObjectVisitor<T> {
            type Value = JsonObject<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(de::value::MapAccessDeserializer::new(map)).map(JsonObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

/// `expected_release` is the caller's validated semver string, without a tag prefix.
/// The returned package signature is checked for format only, not against package bytes.
pub fn select(
    manifest: &[u8],
    detached_signature: &[u8],
    expected_release: &str,
    profile: Profile,
) -> Result<Option<Package>, ManifestError> {
    if manifest.len() > MAX_MANIFEST_BYTES {
        return Err(ManifestError::InvalidMetadata("manifest exceeds 256 KiB".into()));
    }
    if detached_signature.len() > MAX_SIGNATURE_BYTES {
        return Err(ManifestError::InvalidMetadata(
            "manifest signature exceeds 16 KiB".into(),
        ));
    }
    crate::families::check_signature(manifest, detached_signature).map_err(|error| {
        if error.code == "signature_mismatch" {
            ManifestError::UntrustedSignature
        } else {
            ManifestError::InvalidMetadata(error.detail)
        }
    })?;

    let JsonObject(manifest): JsonObject<Manifest> = serde_json::from_slice(manifest)
        .map_err(|error| ManifestError::InvalidMetadata(error.to_string()))?;
    if manifest.schema != 1 {
        return Err(ManifestError::UnsupportedSchema(manifest.schema));
    }
    if manifest.version != expected_release {
        return Err(ManifestError::ReleaseMismatch);
    }

    let mut profiles = HashSet::new();
    let mut selected = None;
    for JsonObject(record) in manifest.packages {
        if !profiles.insert(record.profile) {
            return Err(ManifestError::InvalidMetadata(format!(
                "duplicate profile: {:?}", record.profile
            )));
        }
        let record_profile = record.profile;
        let package = record.validate(expected_release)?;
        if record_profile == profile {
            selected = Some(package);
        }
    }
    Ok(selected)
}

impl Record {
    fn validate(self, version: &str) -> Result<Package, ManifestError> {
        let mismatch = ManifestError::PackageMismatch(self.profile);
        let file = self.profile.file(version);
        let encoded_version = version.replace('+', "%2B");
        let encoded_file = file.replace('+', "%2B");
        let expected_url = format!("{RELEASE_DOWNLOAD}/v{encoded_version}/{encoded_file}");
        if self.file != file || self.url != expected_url {
            return Err(mismatch);
        }
        let url = Url::parse(&self.url).map_err(|_| mismatch)?;

        if self.bytes == 0 {
            return Err(ManifestError::InvalidMetadata("package length must be positive".into()));
        }
        if self.sha256.len() != 64
            || !self.sha256.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ManifestError::InvalidMetadata("invalid package SHA-256".into()));
        }
        if self.signature.len() > MAX_SIGNATURE_BYTES {
            return Err(ManifestError::InvalidMetadata(
                "package signature exceeds 16 KiB".into(),
            ));
        }
        let invalid_signature = || ManifestError::InvalidMetadata("invalid package signature format".into());
        let signature = STANDARD
            .decode(self.signature.as_bytes().trim_ascii())
            .map_err(|_| invalid_signature())?;
        let signature = std::str::from_utf8(&signature).map_err(|_| invalid_signature())?;
        minisign_verify::Signature::decode(signature).map_err(|_| invalid_signature())?;

        Ok(Package {
            file,
            url,
            bytes: self.bytes,
            sha256: self.sha256,
            signature: self.signature,
        })
    }
}

#[cfg(test)]
mod tests;
