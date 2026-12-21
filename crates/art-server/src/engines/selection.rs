//! What the person chose in the settings: `models/active.json`, one slot per choice (the device the local engine
//! runs on, the card, the proxy, the run mode). A job reads it when it starts, so a change takes effect without a
//! restart. Secrets never live here: keys and the proxy password are in the secret store.

use serde_json::Value;
use std::path::Path;

/// Convert a decimal dollar limit to whole microdollars, never rounding up.
/// Zero means unlimited, so a positive sub-micro limit stays at one.
pub(crate) fn limit_micros(raw: &str) -> Option<u64> {
    let raw = raw.strip_prefix('+').unwrap_or(raw);
    let (mantissa, exponent) = match raw.split_once(['e', 'E']) {
        Some((value, power)) => (value, power.parse::<i64>().ok()?),
        None => (raw, 0),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = format!("{whole}{fraction}");
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let significant = digits.trim_start_matches('0');
    if significant.is_empty() {
        return Some(0);
    }
    let places = (significant.len() as i64 - fraction.len() as i64 + 6).saturating_add(exponent);
    if places <= 0 {
        return Some(1);
    }
    if places > 11 {
        return None;
    }
    let n = places as usize;
    let micros = significant.bytes().chain(std::iter::repeat(b'0')).take(n)
        .fold(0u64, |acc, digit| acc * 10 + u64::from(digit - b'0'));
    if micros > 10_000_000_000 || (micros == 10_000_000_000 && significant.bytes().skip(n).any(|b| b != b'0')) {
        return None;
    }
    Some(micros)
}

pub fn load_selection(mroot: &Path) -> Value {
    try_selection(mroot).unwrap_or_else(|_| Value::Object(Default::default()))
}

/// Missing on first run is different from corrupt or unreadable settings.
pub(crate) fn try_selection(mroot: &Path) -> std::io::Result<Value> {
    let bytes = match std::fs::read(mroot.join("active.json")) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Object(Default::default())),
        Err(err) => return Err(err),
    };
    let settings: serde_json::Map<String, Value> = serde_json::from_slice(&bytes)?;
    Ok(Value::Object(settings))
}

pub fn set_selection(mroot: &Path, key: &str, value: &str) -> std::io::Result<()> {
    let _held = selection_writes();
    store_selection(mroot, key, value)
}

fn store_selection(mroot: &Path, key: &str, value: &str) -> std::io::Result<()> {
    let mut v = try_selection(mroot)?;
    v.as_object_mut().expect("load_selection returns object").insert(key.to_string(), Value::String(value.to_string()));
    write_selection(mroot, &v)
}

#[derive(Debug)]
pub(crate) enum PartSelectionError {
    Slot,
    Candidate,
    Write(std::io::Error),
}

fn part_target<'a>(doc: &'a crate::families::Doc, key: &'a str) -> Option<(&'a crate::families::Family, &'a str)> {
    let (family, slot) = key.strip_prefix("part.")?.split_once('.')?;
    let family = doc.family(family)?;
    family.slots.iter().any(|part| part.slot == slot && !part.files.is_empty()).then_some((family, slot))
}

pub(crate) fn set_part_selection(root: &Path, models: &Path, key: &str, value: &str) -> Result<(), PartSelectionError> {
    let _held = selection_writes();
    let doc = crate::families::doc();
    let (family, slot) = part_target(doc, key).ok_or(PartSelectionError::Slot)?;
    if value != "auto" {
        let valid_token = value.strip_prefix("part:")
            .is_some_and(|token| token.len() == 64 && token.bytes().all(|digit| digit.is_ascii_hexdigit()));
        if !valid_token || !crate::families::Folder::new(root).accepts_part(doc, family, slot, value) {
            return Err(PartSelectionError::Candidate);
        }
    }
    store_selection(models, key, value).map_err(PartSelectionError::Write)
}

/// Held from reading active.json to writing it back: the settings routes, an agent and jobs write it at once and
/// share one active.json.tmp. Not reentrant.
pub(crate) fn selection_writes() -> std::sync::MutexGuard<'static, ()> {
    static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    WRITES.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Writes the whole selection (tmp + rename) under an already taken `selection_writes`.
pub fn write_selection(mroot: &Path, selection: &Value) -> std::io::Result<()> {
    let _ = std::fs::create_dir_all(mroot);
    let tmp = mroot.join("active.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(selection).unwrap_or_default())?;
    std::fs::rename(&tmp, mroot.join("active.json"))
}

/// The selection as the API answers it. Secrets never leave: `or_key_set` stands for the OpenRouter key, the
/// password is cut out of `proxy_url` and `proxy_password_set` stands for it.
pub fn public_selection(mroot: &Path) -> Value {
    redact_selection(
        &load_selection(mroot),
        crate::platform::credentials::openrouter_source().is_some(),
        crate::platform::credentials::proxy_password().is_some(),
    )
}

pub(crate) fn redact_selection(selection: &Value, or_key_set: bool, proxy_password_set: bool) -> Value {
    let mut slots = selection.as_object().cloned().unwrap_or_default();
    slots.remove("or_key");
    let mut inline_password = false;
    if let Some(url) = slots.get("proxy_url").and_then(Value::as_str).map(str::to_owned) {
        let (bare, password) = split_proxy_password(&url);
        inline_password = password.is_some();
        slots.insert("proxy_url".into(), Value::String(bare));
    }
    if let Some(url) = slots.get("families_url").and_then(Value::as_str).filter(|url| *url != "default").map(crate::families::bare_address) {
        slots.insert("families_url".into(), Value::String(url));
    }
    slots.insert("or_key_set".into(), Value::Bool(or_key_set));
    slots.insert("proxy_password_set".into(), Value::Bool(proxy_password_set || inline_password));
    Value::Object(slots)
}

/// Clears a slot that names this variant: the variant was removed, so the choice goes back to what is installed.
pub fn clear_selection_if(mroot: &Path, key: &str, variant: &str) -> std::io::Result<()> {
    let _held = selection_writes();
    let mut v = try_selection(mroot)?;
    let slots = v.as_object_mut().expect("load_selection returns object");
    if slots.get(key).and_then(Value::as_str) != Some(variant) {
        return Ok(());
    }
    slots.remove(key);
    write_selection(mroot, &v)
}

pub(super) fn preview_settings(root: &Path) -> art_engine_sdcpp::PreviewSettings {
    use art_engine_sdcpp::{PreviewMode, PreviewSettings};
    let data = load_selection(root);
    PreviewSettings {
        mode: match pick(&data, "preview_mode") {
            Some("proj") => PreviewMode::Projection,
            Some("tae") => PreviewMode::Tiny,
            Some("vae") => PreviewMode::Full,
            Some("off") => PreviewMode::Off,
            Some("auto") => PreviewMode::Auto,
            _ => PreviewMode::Projection,
        },
        interval: pick(&data, "preview_interval").filter(|v| is_selection_value("preview_interval", v)).and_then(|v| v.parse().ok()),
        noisy: pick(&data, "preview_source") == Some("noisy"),
    }
}

fn pick<'a>(sel: &'a Value, key: &str) -> Option<&'a str> {
    sel.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// The slots `POST /engine/select {key, value}` may set, the quantization chosen per model (`quant.<family>`)
/// among them. The proxy changes only through its own form, where the password goes to the secret store and the
/// route is rebuilt at once.
fn checkpoint_key(key: &str) -> bool {
    key.strip_prefix(crate::assets::checkpoints::PREFIX)
        .is_some_and(|sha| sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub fn is_selection_key(key: &str) -> bool {
    matches!(key, "local_backend" | "gpu_index" | "run_mode" | "huggingface_mirror" | "cloud_daily_limit_usd" | "stall_seconds" | "offline" | "families_url" | "download_limit_kbps" | "storage_format" | "image_metrics" | "save_preview_gif" | "preview_mode" | "preview_interval" | "preview_source")
        || super::rules::is_key(key)
        || checkpoint_key(key)
        || quant_family(key).is_some()
        || part_target(crate::families::doc(), key).is_some()
}

/// The family of the catalogue a `quant.<family>` slot names.
fn quant_family(key: &str) -> Option<&'static crate::families::Family> {
    crate::families::doc().family(key.strip_prefix(super::QUANT_SLOT)?)
}

/// How long a running picture may say nothing before the watchdog stops it; the default when the slot is empty.
pub fn stall_limit(mroot: &Path) -> std::time::Duration {
    pick(&load_selection(mroot), "stall_seconds")
        .and_then(|seconds| seconds.parse::<u64>().ok())
        .map_or(crate::jobs::DEFAULT_STALL, std::time::Duration::from_secs)
}

/// Whether `value` is one the slot takes.
pub fn is_selection_value(key: &str, value: &str) -> bool {
    match key {
        _ if checkpoint_key(key) => value == "auto" || crate::families::doc().family(value)
            .is_some_and(|family| family.engine == art_engine_sdcpp::ENGINE_ID),
        "local_backend" => matches!(value, "auto" | "gpu" | "vulkan" | "cpu"),
        "gpu_index" => value == "auto" || value.parse::<u32>().is_ok_and(|i| i < 64),
        "run_mode" => matches!(value, "local" | "cloud" | "mixed"),
        "cloud_daily_limit_usd" => limit_micros(value).is_some(),
        "stall_seconds" => value.parse::<u64>().is_ok_and(|seconds| (30..=86_400).contains(&seconds)),
        "storage_format" => matches!(value,"jph"|"jxl"|"webp"),
        "preview_mode" => matches!(value, "auto" | "proj" | "tae" | "vae" | "off"),
        "preview_interval" => matches!(value, "auto" | "1" | "2" | "4" | "8"),
        "preview_source" => matches!(value, "denoised" | "noisy"),
        "image_metrics" | "save_preview_gif" | "offline" | "huggingface_mirror" => matches!(value, "on" | "off"),
        // below 256 KB/s a 16 MB piece of a download, with four of them sharing the limit, would outlast the ten minutes
        // a piece is given and be fetched again for ever
        "download_limit_kbps" => value.parse::<u64>().is_ok_and(|kbps| kbps == 0 || (256..=10_000_000).contains(&kbps)),
        "families_url" => value == "default" || is_catalogue_address(value),
        other if quant_family(other).is_some() => value == "auto" || quant_family(other).is_some_and(|family| family.variants.iter().any(|variant| variant.quant == value)),
        other => super::rules::is_value(other, value) == Some(true),
    }
}

/// Whether the catalogue of families may be refreshed from `value`: an https address (http only on this
/// computer) that carries nothing secret, so no login, no query and no fragment. The address is logged and
/// answered, and a key in it would go with it.
fn is_catalogue_address(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let scheme = url.scheme() == "https" || (url.scheme() == "http" && local);
    scheme && url.host_str().is_some() && url.username().is_empty() && url.password().is_none() && url.query().is_none() && url.fragment().is_none()
}

/// The device the local engine runs on: the chosen one, and under "auto" the card when it and its driver can run a
/// CUDA build, else the processor.
pub fn local_backend(mroot: &Path) -> &'static str {
    match pick(&load_selection(mroot), "local_backend") {
        Some("cpu") => "cpu",
        Some("vulkan") => "vulkan",
        Some("gpu") | Some("cuda") => "gpu",
        _ => {
            if crate::engines::hw::gpu_report().cuda_build.is_some() {
                "gpu"
            } else {
                "cpu"
            }
        }
    }
}

/// Where pictures are made: `local` unless the person chose `cloud` or `mixed`.
pub fn run_mode(mroot: &Path) -> &'static str {
    match pick(&load_selection(mroot), "run_mode") {
        Some("cloud") => "cloud",
        Some("mixed") => "mixed",
        _ => "local",
    }
}

pub fn proxy_mode(sel: &Value) -> dub_llm::net::ProxyMode {
    use dub_llm::net::ProxyMode;
    match pick(sel, "proxy_mode") {
        Some(mode) => ProxyMode::parse(mode).unwrap_or_else(|| {
            tracing::error!("proxy_mode {mode:?} in active.json is not recognized; using the system setting");
            ProxyMode::System
        }),
        None => ProxyMode::System,
    }
}

/// The kind of a proxy whose address names no scheme.
pub fn proxy_kind(sel: &Value) -> dub_llm::net::ProxyKind {
    pick(sel, "proxy_kind").and_then(dub_llm::net::ProxyKind::parse).unwrap_or_default()
}

/// The address requests take through the person's own proxy: the address of active.json and the stored password.
pub(crate) fn proxy_address(sel: &Value, password: Option<&str>) -> Option<String> {
    pick(sel, "proxy_url").map(|url| proxy_with_password(url, password))
}

pub fn proxy_settings(mroot: &Path) -> dub_llm::net::ProxySettings {
    let sel = load_selection(mroot);
    dub_llm::net::ProxySettings {
        mode: proxy_mode(&sel),
        kind: proxy_kind(&sel),
        address: proxy_address(&sel, crate::platform::credentials::proxy_password().as_deref()),
    }
}

/// Makes the proxy settings the route of every request of the program: at start and on every save of the form.
pub fn apply_proxy_route(mroot: &Path) {
    let settings = proxy_settings(mroot);
    if settings.mode == dub_llm::net::ProxyMode::Custom {
        match dub_llm::net::normalize(settings.address.as_deref().unwrap_or_default(), settings.kind) {
            Ok(url) => tracing::info!("proxy: custom, {}", dub_llm::net::masked(url.as_str())),
            Err(e) => tracing::error!("proxy: the custom address is unreadable ({e:#}); requests go direct until it is fixed in the settings"),
        }
    } else {
        tracing::info!("proxy: {}", settings.mode.as_str());
    }
    dub_llm::net::set(settings);
}

/// `[scheme://][user[:password]@]host…` as (before the userinfo, user, password, after `@`).
fn proxy_userinfo(url: &str) -> Option<(&str, &str, Option<&str>, &str)> {
    let start = url.find("://").map_or(0, |scheme| scheme + 3);
    let rest = &url[start..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let at = rest[..authority_end].rfind('@')?;
    let (user, password) = match rest[..at].split_once(':') {
        Some((user, password)) => (user, Some(password)),
        None => (&rest[..at], None),
    };
    Some((&url[..start], user, password, &rest[at + 1..]))
}

/// The proxy address without its password, and the password decoded. The login stays in the address.
pub fn split_proxy_password(url: &str) -> (String, Option<String>) {
    match proxy_userinfo(url) {
        Some((head, user, Some(password), tail)) => (
            format!("{head}{user}@{tail}"),
            Some(dub_llm::net::decode_userinfo(password)).filter(|p| !p.is_empty()),
        ),
        _ => (url.to_string(), None),
    }
}

pub fn proxy_has_user(url: &str) -> bool {
    proxy_userinfo(url).is_some_and(|(_, user, _, _)| !user.is_empty())
}

/// Puts the password into an address that has a login and no password; any other address stays as it is.
pub fn proxy_with_password(url: &str, password: Option<&str>) -> String {
    match (proxy_userinfo(url), password.filter(|p| !p.is_empty())) {
        (Some((head, user, None, tail)), Some(password)) if !user.is_empty() => {
            format!("{head}{user}:{}@{tail}", dub_llm::net::encode_userinfo(password))
        }
        _ => url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_proxy_password_is_split_off_and_put_back() {
        assert_eq!(
            split_proxy_password("http://alice:p%40ss:w@proxy.lan:3128"),
            ("http://alice@proxy.lan:3128".to_string(), Some("p@ss:w".to_string()))
        );
        assert_eq!(split_proxy_password("socks5://proxy.lan:1080"), ("socks5://proxy.lan:1080".to_string(), None));
        assert_eq!(split_proxy_password("http://alice@proxy.lan:3128"), ("http://alice@proxy.lan:3128".to_string(), None));
        assert_eq!(proxy_with_password("http://alice@proxy.lan:3128", Some("p@ss:w")), "http://alice:p%40ss%3Aw@proxy.lan:3128");
        for password in ["p@ss:w", "pa/ss?#", "100%", "пароль"] {
            let (_, back) = split_proxy_password(&proxy_with_password("http://alice@proxy.lan:3128", Some(password)));
            assert_eq!(back.as_deref(), Some(password));
        }
        assert_eq!(proxy_with_password("http://alice:own@proxy.lan:3128", Some("stored")), "http://alice:own@proxy.lan:3128");
        assert_eq!(proxy_with_password("http://proxy.lan:3128", Some("stored")), "http://proxy.lan:3128");
        assert!(proxy_has_user("http://alice@proxy.lan:3128") && !proxy_has_user("http://proxy.lan:3128"));
    }

    #[test]
    fn the_public_selection_carries_flags_instead_of_secrets() {
        let selection = json!({
            "local_backend": "gpu",
            "or_key": "sk-or-v1-secret",
            "proxy_url": "http://alice:hunter2@proxy.lan:3128",
        });
        let public = redact_selection(&selection, true, false);
        let text = public.to_string();
        assert!(!text.contains("sk-or-v1-secret") && !text.contains("hunter2") && !text.contains("\"or_key\""));
        assert_eq!(public["proxy_url"], "http://alice@proxy.lan:3128");
        assert_eq!(public["or_key_set"], true);
        assert_eq!(public["proxy_password_set"], true);
        assert_eq!(public["local_backend"], "gpu");
    }

    #[test]
    fn secrets_and_the_proxy_are_not_selection_slots() {
        assert!(!is_selection_key("or_key") && !is_selection_key("proxy_url") && !is_selection_key("proxy_mode"));
        assert!(is_selection_key("save_preview_gif") && is_selection_value("save_preview_gif", "on"));
        assert!(!is_selection_value("save_preview_gif", "true"));
        assert!(!is_selection_value("preview_interval", "0"));
        assert!(is_selection_key("local_backend") && is_selection_value("local_backend", "vulkan"));
        assert!(!is_selection_value("local_backend", "tpu") && !is_selection_value("run_mode", "remote"));
    }

    #[test]
    fn the_address_of_the_catalogue_carries_no_key() {
        for taken in ["default", "https://host.example/catalog/families.json", "http://127.0.0.1:8080/families.json", "http://localhost/families.json", "http://[::1]:9/families.json"] {
            assert!(is_selection_value("families_url", taken), "{taken}");
        }
        for refused in [
            "https://alice:token@host.example/families.json",
            "https://alice@host.example/families.json",
            "https://host.example/families.json?token=abc",
            "https://host.example/families.json#abc",
            "http://host.example/families.json",
            "ftp://host.example/families.json",
            "families.json",
        ] {
            assert!(!is_selection_value("families_url", refused), "{refused}");
        }
        // an address kept before the rule, or written by hand, is answered bare
        let public = redact_selection(&json!({ "families_url": "https://alice:token@host.example/families.json?key=abc" }), false, false);
        assert_eq!(public["families_url"], "https://host.example/families.json");
        assert_eq!(redact_selection(&json!({ "families_url": "default" }), false, false)["families_url"], "default");
    }

    #[test]
    fn the_stall_limit_is_a_setting_with_a_default_and_a_range() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(stall_limit(root.path()), crate::jobs::DEFAULT_STALL);
        assert!(is_selection_key("stall_seconds"));
        assert!(is_selection_value("stall_seconds", "30") && is_selection_value("stall_seconds", "86400"));
        assert!(!is_selection_value("stall_seconds", "29") && !is_selection_value("stall_seconds", "86401") && !is_selection_value("stall_seconds", "soon"));
        set_selection(root.path(), "stall_seconds", "120").unwrap();
        assert_eq!(stall_limit(root.path()), std::time::Duration::from_secs(120));
    }
}
