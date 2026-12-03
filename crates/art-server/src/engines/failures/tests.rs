use super::*;

#[test]
fn every_code_of_the_table_has_words_and_an_action() {
    let _language = crate::i18n::test_language("en");
    for (code, explained) in crash_table() {
        assert!(code.starts_with("0xC0"), "{code}");
        assert!(explained.text.len() > 40 && !explained.text.starts_with("failure-"), "{code}: {}", explained.text);
    }
    let table = crash_table();
    for code in ["0xC0000135", "0xC000001D", "0xC0000005"] {
        assert!(table.iter().any(|(known, _)| known == code), "{code} is in the table");
    }
}

#[test]
fn the_three_codes_of_the_spec_say_what_to_do() {
    let _language = crate::i18n::test_language("en");
    let said = |code: &str| explain_exception(code).unwrap().text;
    assert!(said("0xC0000135").contains("Visual C++") && said("0xC0000135").contains("driver"));
    assert!(said("0xc000001d").contains("another build"), "{}", said("0xc000001d"));
    assert!(said("C0000005").contains("graphics memory"));
    assert_eq!(explain_exception("0xC0000135").unwrap().cause, "dll_not_found");
    assert!(explain_exception("0x12345678").is_none());
    assert!(explain_exception("not a code").is_none());
}

#[test]
fn every_language_has_the_words_of_every_code() {
    let _language = crate::i18n::test_language("en");
    for lang in crate::i18n::LANGUAGES {
        crate::i18n::set_language(lang).unwrap();
        for (code, explained) in crash_table() {
            assert!(!explained.text.starts_with("failure-"), "{lang} {code}");
        }
    }
}

#[test]
fn a_loader_error_is_told_by_what_the_system_says() {
    let _language = crate::i18n::test_language("en");
    let say = |detail: &str| explain_engine("engine_library_failed", detail, Distro::Other).map(|e| e.cause);
    assert_eq!(say(r"C:\a\stable-diffusion.dll: LoadLibraryExW failed: The specified module could not be found. (os error 126)"), Some("dll_not_found"));
    assert_eq!(say(r"C:\a\stable-diffusion.dll: %1 is not a valid Win32 application. (os error 193)"), Some("bad_image"));
    assert_eq!(say(r"C:\a\stable-diffusion.dll: A dynamic link library (DLL) initialization routine failed. (os error 1114)"), Some("dll_init_failed"));
    assert_eq!(say("/a/libstable-diffusion.so: libgomp.so.1: cannot open shared object file: No such file or directory"), Some("libgomp"));
    assert_eq!(say("/a/lib.so: libvulkan.so.1: cannot open shared object file"), Some("libvulkan"));
    assert_eq!(say("/a/lib.so: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38' not found"), Some("glibc"));
    assert_eq!(say("something else entirely"), None);
}

#[test]
fn a_missing_library_names_what_the_loader_named() {
    let _language = crate::i18n::test_language("en");
    let said = explain_engine("engine_library_failed", r"C:\a\stable-diffusion.dll: cublas64_12.dll cannot open shared object file", Distro::Other).unwrap();
    assert!(said.text.contains("cublas64_12.dll"), "{}", said.text);
}

#[test]
fn a_library_that_did_not_start_is_named_in_brackets_after_the_sentence() {
    let _language = crate::i18n::test_language("en");
    let detail = r"C:\a\stable-diffusion.dll: A dynamic link library (DLL) initialization routine failed. (os error 1114)";
    let said = |detail: &str| explain_engine("engine_library_failed", detail, Distro::Other).unwrap().text;
    assert!(said(detail).starts_with("A library of the engine did not start (stable-diffusion.dll). Usually"), "{}", said(detail));
    assert!(said("initialization routine failed").starts_with("A library of the engine did not start. Usually"), "{}", said("initialization routine failed"));
    crate::i18n::set_language("ru").unwrap();
    assert!(said(detail).starts_with("Библиотека движка не запустилась (stable-diffusion.dll). Обычно"), "{}", said(detail));
    for lang in crate::i18n::LANGUAGES {
        crate::i18n::set_language(lang).unwrap();
        let text = said(detail);
        assert!(text.contains(" (stable-diffusion.dll)") && !text.contains("failure-"), "{lang}: {text}");
        let missing = explain_engine("engine_library_failed", r"C:\a\stable-diffusion.dll: cublas64_12.dll: The specified module could not be found. (os error 126)", Distro::Other).unwrap().text;
        assert!(missing.contains(" (cublas64_12.dll)"), "{lang}: {missing}");
    }
}

#[test]
fn linux_commands_are_for_the_family_of_the_system() {
    let release = |id: &str, like: &str| format!("NAME=\"x\"\nID={id}\nID_LIKE=\"{like}\"\n");
    assert_eq!(Distro::of(&release("ubuntu", "debian")), Distro::Debian);
    assert_eq!(Distro::of(&release("pop", "ubuntu debian")), Distro::Debian);
    assert_eq!(Distro::of(&release("fedora", "")), Distro::Fedora);
    assert_eq!(Distro::of(&release("rocky", "rhel centos fedora")), Distro::Fedora);
    assert_eq!(Distro::of(&release("manjaro", "arch")), Distro::Arch);
    assert_eq!(Distro::of(&release("opensuse-tumbleweed", "opensuse suse")), Distro::Suse);
    assert_eq!(Distro::of("ID=gentoo\n"), Distro::Other);
    assert_eq!(linux_command("libgomp", Distro::Debian).as_deref(), Some("sudo apt install libgomp1"));
    assert_eq!(linux_command("libvulkan", Distro::Fedora).as_deref(), Some("sudo dnf install vulkan-loader"));
    assert_eq!(linux_command("libgomp", Distro::Other), None);
    let _language = crate::i18n::test_language("en");
    let with = explain_engine("engine_library_failed", "x: libgomp.so.1: cannot open shared object file", Distro::Arch).unwrap();
    assert_eq!(with.command.as_deref(), Some("sudo pacman -S gcc-libs"));
    assert!(with.text.contains("sudo pacman -S gcc-libs"));
    let without = explain_engine("engine_library_failed", "x: libgomp.so.1: cannot open shared object file", Distro::Other).unwrap();
    assert!(without.command.is_none() && !without.text.contains("sudo"));
}

#[test]
fn a_glibc_version_error_offers_only_a_supported_system_package_update() {
    let _language = crate::i18n::test_language("en");
    let say = |os_release, detail| explain_engine("engine_library_failed", detail, Distro::of(os_release)).unwrap();
    let glibc = "/lib/libc.so.6: version 'GLIBC_2.38' not found (required by /a/libvulkan.so.1)";
    let guidance = "The engine needs a newer glibc than this system has. Update the system, or use a build of the engine made for older systems.";
    for (os_release, expected) in [
        ("ID='ubuntu'\nID_LIKE=debian\n", "sudo apt install --only-upgrade libc6"),
        ("ID=\"fedora\"\n", "sudo dnf upgrade glibc"),
        ("ID=arch\n", "pacman -Q glibc"),
        ("ID=opensuse\n", "rpm -q glibc"),
        ("ID=opensuse-tumbleweed\nID_LIKE=\"opensuse suse\"\n", "rpm -q glibc"),
    ] {
        let help = say(os_release, glibc);
        assert_eq!(help.cause, "glibc");
        assert_eq!(help.command.as_deref(), Some(expected));
        assert_eq!(help.text, format!("{guidance}\n\n{expected}"));
    }

    let help = say("ID=custom\n", glibc);
    assert_eq!(help.cause, "glibc");
    assert_eq!(help.command, None);
    assert_eq!(help.text, guidance);

    for (os_release, detail) in [
        ("ID=ubuntu\n", "/lib/libstdc++.so.6: version 'GLIBCXX_3.4.30' not found"),
        ("ID=arch\n", "/lib/libstdc++.so.6: version 'CXXABI_1.3.13' not found"),
    ] {
        let help = say(os_release, detail);
        assert_eq!(help.cause, "glibc");
        assert_eq!(help.command, None);
        assert_eq!(help.text, guidance);
    }
    let windows = say("ID=ubuntu\n", r"C:\a\stable-diffusion.dll: The specified module could not be found. (os error 126)");
    assert_eq!(windows.cause, "dll_not_found");
    assert_eq!(windows.command, None);
}

#[test]
fn the_start_failures_of_the_engine_are_told_with_their_details() {
    let _language = crate::i18n::test_language("en");
    let missing = explain_engine("engine_library_missing", r"D:\models\engine\sd-vulkan\stable-diffusion.dll", Distro::Other).unwrap();
    assert!(missing.text.contains(r"D:\models\engine\sd-vulkan\stable-diffusion.dll") && missing.text.contains("Engines"), "{}", missing.text);
    let wrong = explain_engine("engine_version_unknown", "deadbee", Distro::Other).unwrap();
    assert!(wrong.text.contains("deadbee"), "{}", wrong.text);
    let floor = explain_engine("cpu_unsupported", "avx2, bmi2", Distro::Other).unwrap();
    assert!(floor.text.contains("avx2, bmi2") && floor.text.contains("AVX2"), "{}", floor.text);
    assert_eq!(explain_engine("load_failed", "x", Distro::Other), None);
}

#[test]
fn a_processor_under_the_floor_is_named_by_what_it_lacks() {
    let all = |_: &str| true;
    assert_eq!(floor_of(&all, ""), Floor { ok: true, missing: vec![] });
    let no_avx2 = |name: &str| name != "avx2";
    assert_eq!(floor_of(&no_avx2, "").missing, ["avx2"]);
    assert_eq!(floor_of(&all, "AVX2, bmi2").missing, ["avx2", "bmi2"], "the emulation hides what is named");
    assert!(!floor_of(&all, "fma").ok);
    assert_eq!(FLOOR, ["avx2", "fma", "f16c", "bmi2"]);
}

fn log_with(runs: &[&[&str]]) -> String {
    let mut text = String::new();
    for run in runs {
        text.push_str("==== Art Studio 0.1.0 started 2026-11-17 10:00:00 (pid 1)\n");
        for line in *run {
            text.push_str(line);
            text.push('\n');
        }
    }
    text
}

#[test]
fn the_crash_of_the_run_before_is_read_from_the_log() {
    let crash = "2026-11-17 10:05:00 [CRASH] exception 0xc0000005 (access violation) in C:\\a\\stable-diffusion.dll at offset 0x1f2a30, thread art-job";
    let log = log_with(&[&["2026-11-17 10:00:01  INFO ok"], &["2026-11-17 10:01:00  INFO job", crash], &["2026-11-17 11:00:00  INFO fine"]]);
    let found = previous_run_crash(&log).unwrap();
    assert_eq!((found.kind, found.code.as_deref(), found.when.as_str()), ("crash", Some("0xC0000005"), "2026-11-17 10:05:00"));
    assert_eq!(found.module.as_deref(), Some("C:\\a\\stable-diffusion.dll"));
}

#[test]
fn a_crash_is_not_read_twice_and_a_clean_run_has_none() {
    let crash = "2026-11-17 10:05:00 [CRASH] exception 0xc000001d (an instruction this processor does not have) in x.dll at offset 0x1, thread t";
    let twice = log_with(&[&[crash], &["a"], &["b"]]);
    assert_eq!(previous_run_crash(&twice), None, "the run after the crash was a clean one");
    assert_eq!(previous_run_crash(&log_with(&[&["a"], &["b"]])), None);
    assert_eq!(previous_run_crash(&log_with(&[&[crash]])), None, "the only run is the one reading");
    assert_eq!(previous_run_crash(""), None);
}

#[test]
fn a_caught_panic_is_not_a_crash_of_the_run() {
    let panic = "2026-11-17 10:05:00 [PANIC] thread art-job: index out of bounds";
    assert_eq!(previous_run_crash(&log_with(&[&[panic, "2026-11-17 10:06:00  INFO went on"], &["next"]])), None);
}
