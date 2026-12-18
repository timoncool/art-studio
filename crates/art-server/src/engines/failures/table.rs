use serde::Serialize;

/// A failure in the words of the window's language, with what to do about it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Explained {
    /// A stable name of the cause, for tests and for the window to pick an icon by.
    pub(crate) cause: &'static str,
    pub(crate) text: String,
    /// A command the person can copy, when the cause has one for their system.
    pub(crate) command: Option<String>,
}

/// The Linux family a command is written for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Distro {
    Debian,
    Fedora,
    Arch,
    Suse,
    Other,
}

impl Distro {
    /// From the text of `/etc/os-release`: `ID` and `ID_LIKE` name the family.
    pub(crate) fn of(os_release: &str) -> Distro {
        let value = |key: &str| {
            let raw = os_release.lines().find_map(|line| line.strip_prefix(key)).unwrap_or("").trim();
            let unquoted = raw.strip_prefix('"').and_then(|value| value.strip_suffix('"'))
                .or_else(|| raw.strip_prefix('\'').and_then(|value| value.strip_suffix('\'')));
            unquoted.unwrap_or(raw).to_ascii_lowercase()
        };
        let words = format!("{} {}", value("ID="), value("ID_LIKE="));
        let has = |names: &[&str]| words.split_whitespace().any(|word| names.contains(&word));
        if has(&["debian", "ubuntu", "linuxmint", "pop"]) {
            Distro::Debian
        } else if has(&["fedora", "rhel", "centos", "rocky", "almalinux"]) {
            Distro::Fedora
        } else if has(&["arch", "manjaro", "endeavouros"]) {
            Distro::Arch
        } else if has(&["suse", "opensuse", "sles"]) {
            Distro::Suse
        } else {
            Distro::Other
        }
    }

    pub(crate) fn this_system() -> Distro {
        if !cfg!(target_os = "linux") {
            return Distro::Other;
        }
        std::fs::read_to_string("/etc/os-release").map(|text| Distro::of(&text)).unwrap_or(Distro::Other)
    }
}

/// A package command for the distro's own repositories.
pub(crate) fn linux_command(library: &str, distro: Distro) -> Option<String> {
    let package = match (library, distro) {
        ("libgomp", Distro::Debian) => "sudo apt install libgomp1",
        ("libgomp", Distro::Fedora) => "sudo dnf install libgomp",
        ("libgomp", Distro::Arch) => "sudo pacman -S gcc-libs",
        ("libgomp", Distro::Suse) => "sudo zypper install libgomp1",
        ("libvulkan", Distro::Debian) => "sudo apt install libvulkan1",
        ("libvulkan", Distro::Fedora) => "sudo dnf install vulkan-loader",
        ("libvulkan", Distro::Arch) => "sudo pacman -S vulkan-icd-loader",
        ("libvulkan", Distro::Suse) => "sudo zypper install libvulkan1",
        ("glibc", Distro::Debian) => "sudo apt install --only-upgrade libc6",
        ("glibc", Distro::Fedora) => "sudo dnf upgrade glibc",
        ("glibc", Distro::Arch) => "pacman -Q glibc",
        ("glibc", Distro::Suse) => "rpm -q glibc",
        _ => return None,
    };
    Some(package.to_string())
}

/// The exception codes of Windows an engine's crash comes with, and their cause.
const CODES: &[(u32, &str)] = &[
    (0xC000_0135, "dll_not_found"),
    (0xC000_001D, "illegal_instruction"),
    (0xC000_0005, "access_violation"),
    (0xC000_00FD, "stack_overflow"),
    (0xC000_0142, "dll_init_failed"),
    (0xC000_007B, "bad_image"),
    (0xC000_0409, "fast_fail"),
    (0xC000_0374, "heap_corruption"),
    (0xC000_0017, "no_memory"),
];

fn words(cause: &str, what: &str) -> Option<String> {
    Some(match cause {
        "dll_not_found" => t!("failure-dll-not-found", what = what.to_string()),
        "illegal_instruction" => t!("failure-illegal-instruction"),
        "access_violation" => t!("failure-access-violation"),
        "stack_overflow" => t!("failure-stack-overflow"),
        "dll_init_failed" => t!("failure-dll-init-failed", what = what.to_string()),
        "bad_image" => t!("failure-bad-image"),
        "fast_fail" => t!("failure-fast-fail"),
        "heap_corruption" => t!("failure-heap-corruption"),
        "no_memory" => t!("failure-no-memory"),
        _ => return None,
    })
}

/// The words for an exception code of the log, `0xC0000005` or `c0000005`; none for a code not in the table.
pub(crate) fn explain_exception(code: &str) -> Option<Explained> {
    let number = u32::from_str_radix(code.trim().trim_start_matches("0x").trim_start_matches("0X"), 16).ok()?;
    let cause = CODES.iter().find(|(known, _)| *known == number)?.1;
    Some(Explained { cause, text: words(cause, "")?, command: None })
}

/// Every code of the table with its words, for the window to show.
pub(crate) fn crash_table() -> Vec<(String, Explained)> {
    CODES.iter().filter_map(|(code, cause)| Some((format!("0x{code:08X}"), Explained { cause, text: words(cause, "")?, command: None }))).collect()
}

/// The DLLs or shared libraries a loader's message names.
fn libraries_named(detail: &str) -> Vec<String> {
    static NAMES: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let names = NAMES.get_or_init(|| regex::Regex::new(r"(?i)([A-Za-z0-9_.+-]+\.(?:dll|so(?:\.[0-9]+)*))").expect("library pattern"));
    let mut found: Vec<String> = names.captures_iter(detail).map(|c| c[1].to_string()).collect();
    found.dedup();
    found
}

/// The libraries as the messages put them after their sentence, ` (a.dll, b.dll)`; nothing when there are none.
fn in_brackets(names: &[String]) -> String {
    if names.is_empty() {
        String::new()
    } else {
        format!(" ({})", names.join(", "))
    }
}

fn missing_glibc_version(detail: &str) -> bool {
    static VERSION: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    VERSION.get_or_init(|| {
        regex::Regex::new(r#"version [\x60'"]?glibc_[0-9]+(?:\.[0-9]+)+['"]? not found"#)
            .expect("glibc version pattern")
    }).is_match(detail)
}

/// What an error of the engine means, told with an action; none when the error has no cause here that the person
/// can act on, so the engine's own words stay.
pub(crate) fn explain_engine(code: &str, detail: &str, distro: Distro) -> Option<Explained> {
    let lower = detail.to_ascii_lowercase();
    match code {
        "cpu_unsupported" => Some(Explained { cause: "cpu_floor", text: t!("failure-cpu-floor", missing = detail.to_string()), command: None }),
        "needs_engine_update" => {
            let id = detail.split(':').next().unwrap_or(detail);
            let family = crate::families::doc().families.iter().find(|f| f.id == id)
                .map(|f| f.name.as_str()).unwrap_or(id);
            Some(Explained { cause: "needs_engine_update", text: t!("families-state-needs-engine-update", family = family.to_string()), command: None })
        }
        "engine_updating" => Some(Explained { cause: "engine_updating", text: t!("failure-engine-updating"), command: None }),
        "engine_library_missing" => Some(Explained { cause: "engine_missing", text: t!("failure-engine-missing", path = detail.to_string()), command: None }),
        "engine_version_unknown" => Some(Explained { cause: "wrong_build", text: t!("failure-wrong-build", commit = detail.to_string()), command: None }),
        "engine_library_failed" => {
            let needs_glibc = missing_glibc_version(&lower);
            if needs_glibc || lower.contains("glibcxx_") || lower.contains("cxxabi_") {
                let mut text = t!("failure-glibc");
                let command = needs_glibc.then(|| linux_command("glibc", distro)).flatten();
                if let Some(command) = &command {
                    text.push_str("\n\n");
                    text.push_str(command);
                }
                return Some(Explained { cause: "glibc", text, command });
            }
            if lower.contains("libgomp") {
                let command = linux_command("libgomp", distro);
                let text = match &command {
                    Some(command) => t!("failure-libgomp", command = command.clone()),
                    None => t!("failure-libgomp-generic"),
                };
                return Some(Explained { cause: "libgomp", text, command });
            }
            if lower.contains("libvulkan") {
                let command = linux_command("libvulkan", distro);
                let text = match &command {
                    Some(command) => t!("failure-libvulkan", command = command.clone()),
                    None => t!("failure-libvulkan-generic"),
                };
                return Some(Explained { cause: "libvulkan", text, command });
            }
            if lower.contains("os error 193") || lower.contains("not a valid win32") || lower.contains("wrong elf class") || lower.contains("invalid elf header") || lower.contains("exec format") {
                return Some(Explained { cause: "bad_image", text: t!("failure-bad-image"), command: None });
            }
            if lower.contains("os error 1114") || lower.contains("initialization routine failed") {
                return Some(Explained { cause: "dll_init_failed", text: t!("failure-dll-init-failed", what = in_brackets(&libraries_named(detail))), command: None });
            }
            if lower.contains("os error 126") || lower.contains("module could not be found") || lower.contains("0xc0000135") || lower.contains("cannot open shared object file") || lower.contains("os error 127") {
                let named: Vec<String> = libraries_named(detail).into_iter().skip(1).collect();
                return Some(Explained { cause: "dll_not_found", text: t!("failure-dll-not-found", what = in_brackets(&named)), command: None });
            }
            None
        }
        _ => None,
    }
}
