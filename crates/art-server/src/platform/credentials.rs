//! Local credential storage for cloud providers and the proxy.
//!
//! A desktop Studio has no server to hold secrets for it, so the API key lives
//! beside the other runtime user data. Two rules keep it honest:
//!
//! * the environment variable always wins, so CI and scripted runs never read
//!   or write the user's stored key;
//! * the value is never serialized into settings, catalogs, job records or any
//!   response body — callers can only ask whether a key is configured.
//!
//! Location: `<app folder>/secrets` in the portable layout, otherwise `%LOCALAPPDATA%\Art Studio\secrets`;
//! `ART_STUDIO_SECRETS_DIR` overrides both.

use std::{
    env, fs,
    path::{Path, PathBuf},
};

use anyhow::{bail, Context, Result};
use serde::Serialize;

pub const OPENROUTER_ENV_VAR: &str = "OPENROUTER_API_KEY";
pub const SECRETS_DIR_ENV_VAR: &str = "ART_STUDIO_SECRETS_DIR";
const OPENROUTER_FILE: &str = "openrouter-api-key";
const PROXY_PASSWORD_FILE: &str = "proxy-password";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialSource {
    Environment,
    LocalStore,
}

pub fn openrouter_api_key() -> Option<(String, CredentialSource)> {
    if let Some(key) = env::var(OPENROUTER_ENV_VAR).ok().map(|key| key.trim().to_owned()).filter(|key| !key.is_empty()) {
        return Some((key, CredentialSource::Environment));
    }
    let stored = read_secret(&secrets_dir()?, OPENROUTER_FILE)?;
    Some((stored, CredentialSource::LocalStore))
}

pub fn openrouter_source() -> Option<CredentialSource> {
    openrouter_api_key().map(|(_, source)| source)
}

pub const API_TOKEN_ENV_VAR: &str = "ART_STUDIO_API_TOKEN";
const API_TOKEN_FILE: &str = "api-token";

/// The key other programs give the studio's OpenAI-compatible API; none — the API is open to this computer.
pub fn api_token() -> Option<(String, CredentialSource)> {
    if let Some(key) = env::var(API_TOKEN_ENV_VAR).ok().map(|key| key.trim().to_owned()).filter(|key| !key.is_empty()) {
        return Some((key, CredentialSource::Environment));
    }
    Some((read_secret(&secrets_dir()?, API_TOKEN_FILE)?, CredentialSource::LocalStore))
}

/// Stores or clears the key. Refuses to shadow an environment credential so a
/// user never believes they replaced a key that the process is not using.
pub fn store_openrouter_api_key(api_key: Option<&str>) -> Result<Option<CredentialSource>> {
    if env::var(OPENROUTER_ENV_VAR).is_ok_and(|key| !key.trim().is_empty()) {
        bail!("{OPENROUTER_ENV_VAR} is set in this environment and takes priority; unset it before storing a key in Studio");
    }
    let dir = secrets_dir().context("no per-user application data directory for credential storage")?;
    let stored = store_openrouter_api_key_in(&dir, api_key)?;
    Ok(stored.then_some(CredentialSource::LocalStore))
}

/// Explicit-store operations leave environment precedence to their caller.
pub(crate) fn store_openrouter_api_key_in(dir: &Path, api_key: Option<&str>) -> Result<bool> {
    write_secret(dir, OPENROUTER_FILE, api_key, "an OpenRouter API key must be a single line")
}

/// The proxy password is stored apart from the proxy address.
pub fn proxy_password() -> Option<String> {
    read_secret(&secrets_dir()?, PROXY_PASSWORD_FILE)
}

/// Some stores the password; None or empty removes it.
pub(crate) fn store_proxy_password_in(dir: &Path, password: Option<&str>) -> Result<bool> {
    write_secret(dir, PROXY_PASSWORD_FILE, password, "a proxy password must be a single line",
    )
}

pub(crate) fn proxy_password_in(dir: &Path) -> Option<String> {
    read_secret(dir, PROXY_PASSWORD_FILE)
}

/// The keys of the model sites of the catalogue: (site id, environment variable, file in the store).
const SITE_KEYS: &[(&str, &str, &str)] = &[("civitai", "CIVITAI_API_KEY", "civitai-api-key"), ("hf", "HF_TOKEN", "hf-token")];

fn site_names(site: &str) -> Option<(&'static str, &'static str)> {
    SITE_KEYS.iter().find(|(id, _, _)| *id == site).map(|(_, variable, file)| (*variable, *file))
}

/// The key of a model site (`civitai`, `hf`): the environment variable wins over the store in `dir`.
pub(crate) fn site_key_in(dir: Option<&Path>, site: &str) -> Option<(String, CredentialSource)> {
    let (variable, file) = site_names(site)?;
    if let Some(key) = env::var(variable).ok().map(|key| key.trim().to_owned()).filter(|key| !key.is_empty()) {
        return Some((key, CredentialSource::Environment));
    }
    Some((read_secret(dir?, file)?, CredentialSource::LocalStore))
}

/// Some stores the site's key; None or empty removes it. Environment precedence is the caller's.
pub(crate) fn store_site_key_in(dir: &Path, site: &str, key: Option<&str>) -> Result<bool> {
    let Some((_, file)) = site_names(site) else { bail!("{site} is not a model site with a key") };
    write_secret(dir, file, key, "a key must be a single line")
}

pub fn secrets_dir() -> Option<PathBuf> {
    if let Some(dir) = env::var_os(SECRETS_DIR_ENV_VAR).filter(|dir| !dir.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    // Tests must never reach the user's real store, whatever path led here.
    if cfg!(test) {
        return Some(env::temp_dir().join(format!("art-studio-test-secrets-{}", std::process::id())));
    }
    if let Some(app) = portable_app_dir() {
        return Some(app.join("secrets"));
    }

    #[cfg(windows)]
    {
        if let Some(root) = env::var_os("LOCALAPPDATA").or_else(|| env::var_os("APPDATA")) {
            return Some(PathBuf::from(root).join("Art Studio").join("secrets"));
        }
    }

    #[cfg(not(windows))]
    {
        if let Some(root) = env::var_os("XDG_DATA_HOME") {
            return Some(PathBuf::from(root).join("art-studio").join("secrets"));
        }
        if let Some(home) = env::var_os("HOME") {
            return Some(PathBuf::from(home).join(".local/share/art-studio/secrets"));
        }
    }

    None
}

/// Same marker as `is_portable` in desktop/src-tauri: `frontend/` and `models/` beside the exe.
fn portable_app_dir() -> Option<PathBuf> {
    let dir = env::current_exe().ok()?.parent()?.to_path_buf();
    (dir.join("frontend").is_dir() && dir.join("models").is_dir()).then_some(dir)
}

fn read_secret(dir: &Path, name: &str) -> Option<String> {
    let path = dir.join(name);
    match fs::read_to_string(&path) {
        Ok(text) => Some(text.trim().to_owned()).filter(|value| !value.is_empty()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            tracing::error!("secret {} is unreadable: {error}", path.display());
            None
        }
    }
}

/// Some writes atomically (a crash never leaves half a key); None or empty removes. Returns whether a value is stored.
fn write_secret(dir: &Path, name: &str, value: Option<&str>, multiline_error: &str,
) -> Result<bool> {
    let path = dir.join(name);
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            if value.contains(['\r', '\n']) {
                bail!("{multiline_error}");
            }
            fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
            super::fs::write_atomic(&path, value.as_bytes()).map_err(anyhow::Error::msg)?;
            Ok(true)
        }
        None => {
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(error).with_context(|| format!("remove {}", path.display()))
                }
            }
            Ok(false)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("art-credentials-{tag}-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_environment_key_is_reported_as_such() {
        // The variable is process-wide; only assert the branch that does not
        // depend on mutating global state in a parallel test run.
        if let Ok(key) = env::var(OPENROUTER_ENV_VAR) {
            if !key.trim().is_empty() {
                assert_eq!(openrouter_source(), Some(CredentialSource::Environment));
            }
        }
    }

    #[test]
    fn storing_is_refused_while_the_environment_variable_wins() {
        if env::var(OPENROUTER_ENV_VAR).is_ok_and(|key| !key.trim().is_empty()) {
            assert!(store_openrouter_api_key(Some("test")).is_err());
        }
    }

    #[test]
    fn a_secret_is_written_whole_and_removed_on_empty() {
        let dir = scratch("roundtrip");
        assert!(write_secret(&dir, OPENROUTER_FILE, Some("  sk-or-v1-abc \n"), "one line").unwrap());
        assert_eq!(read_secret(&dir, OPENROUTER_FILE).as_deref(), Some("sk-or-v1-abc"));
        assert!(!dir.join(format!("{OPENROUTER_FILE}.tmp")).exists());
        assert!(write_secret(&dir, OPENROUTER_FILE, Some("a\nb"), "one line").is_err());
        assert!(!write_secret(&dir, OPENROUTER_FILE, Some("   "), "one line").unwrap());
        assert_eq!(read_secret(&dir, OPENROUTER_FILE), None);
        assert!(!write_secret(&dir, OPENROUTER_FILE, None, "one line").unwrap());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn tests_never_reach_the_users_store() {
        if env::var_os(SECRETS_DIR_ENV_VAR).is_none() {
            assert!(secrets_dir().unwrap().starts_with(env::temp_dir()));
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_locked_secret_keeps_its_value_without_leaving_temporary_files() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        store_openrouter_api_key_in(dir.path(), Some("previous")).unwrap();
        let path = dir.path().join(OPENROUTER_FILE);
        let lock = fs::OpenOptions::new().read(true).share_mode(1).open(&path).unwrap();

        let error = store_openrouter_api_key_in(dir.path(), Some("replacement")).unwrap_err();
        assert!(format!("{error:#}").contains(&path.display().to_string()));
        assert_eq!(read_secret(dir.path(), OPENROUTER_FILE).as_deref(), Some("previous"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        drop(lock);

        store_openrouter_api_key_in(dir.path(), Some("replacement")).unwrap();
        assert_eq!(read_secret(dir.path(), OPENROUTER_FILE).as_deref(), Some("replacement"));
    }
}
