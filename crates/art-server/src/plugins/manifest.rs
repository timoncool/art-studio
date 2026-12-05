use std::collections::BTreeSet;

use reqwest::Url;
use serde::{de, Deserialize, Deserializer, Serialize};

use super::PluginError;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PluginManifest {
    pub(crate) schema_version: u32,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) author: String,
    #[serde(deserialize_with = "required_nullable")]
    pub(crate) repository: Option<String>,
    #[serde(deserialize_with = "required_nullable")]
    pub(crate) license: Option<String>,
    pub(crate) api_version: u32,
    pub(crate) platforms: Vec<Platform>,
    pub(crate) requires_gpu: bool,
    pub(crate) contributions: Vec<String>,
    pub(crate) permissions: PermissionScopes,
    pub(crate) ui: UiMode,
    pub(crate) entrypoint: Entrypoint,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(crate) enum Platform {
    #[serde(rename = "windows-x86_64")]
    WindowsX86_64,
    #[serde(rename = "linux-x86_64")]
    LinuxX86_64,
    #[serde(rename = "macos-aarch64")]
    MacosAarch64,
}

impl Platform {
    pub(super) fn executable_target() -> Option<Self> {
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("windows", "x86_64") => Some(Self::WindowsX86_64),
            ("linux", "x86_64") => Some(Self::LinuxX86_64),
            ("macos", "aarch64") => Some(Self::MacosAarch64),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NetworkScope {
    Loopback,
    Internet,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FolderScope {
    PluginData,
    ProjectsRead,
}

/// Declared scopes used for approval comparisons.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PermissionScopes {
    #[serde(deserialize_with = "unique_set")]
    pub(crate) network: BTreeSet<NetworkScope>,
    #[serde(deserialize_with = "unique_set")]
    pub(crate) folders: BTreeSet<FolderScope>,
    pub(crate) processes: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) gpu: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum UiMode {
    None,
    Declarative,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entrypoint {
    pub(crate) command: String,
    pub(crate) args: Vec<String>,
}

fn required_nullable<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Option::deserialize(deserializer)
}

fn unique_set<'de, D, T>(deserializer: D) -> Result<BTreeSet<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Ord,
{
    let values = Vec::<T>::deserialize(deserializer)?;
    let count = values.len();
    let values = values.into_iter().collect::<BTreeSet<_>>();
    if values.len() != count {
        return Err(de::Error::custom("duplicate permission scope"));
    }
    Ok(values)
}

pub(crate) fn validate_manifest(manifest: &PluginManifest) -> Result<(), PluginError> {
    let invalid = PluginError::InvalidManifest;
    if manifest.schema_version != 1 {
        return Err(invalid("schema_version"));
    }
    if manifest.api_version != 1 {
        return Err(invalid("api_version"));
    }
    if !valid_id(&manifest.id) {
        return Err(invalid("id"));
    }
    if !valid_version(&manifest.version) {
        return Err(invalid("version"));
    }
    if !nonblank_name(&manifest.name) {
        return Err(invalid("name"));
    }
    if !nonblank_name(&manifest.author) {
        return Err(invalid("author"));
    }
    if manifest
        .repository
        .as_deref()
        .is_some_and(|repository| !https_url(repository))
    {
        return Err(invalid("repository"));
    }
    if manifest
        .license
        .as_deref()
        .is_some_and(|license| license.chars().any(char::is_control))
    {
        return Err(invalid("license"));
    }
    let platforms = manifest.platforms.iter().collect::<BTreeSet<_>>();
    if platforms.is_empty() || platforms.len() != manifest.platforms.len() {
        return Err(invalid("platforms"));
    }
    let contributions = manifest.contributions.iter().collect::<BTreeSet<_>>();
    if contributions.len() != manifest.contributions.len()
        || !contributions.into_iter().all(|name| contribution(name))
    {
        return Err(invalid("contributions"));
    }
    if !valid_command(&manifest.entrypoint.command) {
        return Err(invalid("entrypoint.command"));
    }
    if manifest.entrypoint.args.len() > 64
        || manifest
            .entrypoint
            .args
            .iter()
            .any(|arg| !bounded_text(arg, 1024))
    {
        return Err(invalid("entrypoint.args"));
    }
    Ok(())
}

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() <= 64 && identifier(id, '-')
}

fn identifier(value: &str, separator: char) -> bool {
    value.split(separator).all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    })
}

fn contribution(value: &str) -> bool {
    value.as_bytes().first().is_some_and(u8::is_ascii_lowercase) && identifier(value, '_')
}

fn valid_version(version: &str) -> bool {
    let mut parts = version.split('.');
    (0..3).all(|_| {
        parts.next().is_some_and(|part| {
            (part == "0" || !part.starts_with('0'))
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u32>().is_ok()
        })
    }) && parts.next().is_none()
}

fn bounded_text(text: &str, max_chars: usize) -> bool {
    text.chars().count() <= max_chars && !text.chars().any(char::is_control)
}

fn nonblank_name(text: &str) -> bool {
    bounded_text(text, 128) && !text.trim().is_empty()
}

fn https_url(value: &str) -> bool {
    value
        .split_once("://")
        .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("https"))
        && !value
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\')
        && Url::parse(value).is_ok_and(|url| {
            url.scheme() == "https"
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
        })
}

fn valid_command(command: &str) -> bool {
    if command.len() > 255
        || command == "."
        || command == ".."
        || command.ends_with('.')
        || command.ends_with(' ')
        || command.is_empty()
        || command.chars().any(|ch| {
            ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return false;
    }
    let stem = command
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    let port = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !port.is_some_and(|number| {
        matches!(
            number,
            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
        )
    })
}

#[cfg(test)]
#[path = "manifest_tests.rs"]
mod tests;
