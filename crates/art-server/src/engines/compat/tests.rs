use super::*;

fn put(bytes: &mut [u8], at: usize, value: &[u8]) {
    bytes[at..at + value.len()].copy_from_slice(value);
}

/// A 64-bit Windows library with nothing in it but an import table naming `imports`: the smallest file the check
/// reads as a binary.
fn library_importing(imports: &[&str]) -> Vec<u8> {
    const SECTION_AT: usize = 0x200;
    const RVA: u32 = 0x1000;
    let mut file = vec![0u8; SECTION_AT + 0x200];
    put(&mut file, 0, b"MZ");
    put(&mut file, 0x3C, &0x80u32.to_le_bytes());
    put(&mut file, 0x80, b"PE\0\0");
    let coff = 0x84;
    put(&mut file, coff, &0x8664u16.to_le_bytes());
    put(&mut file, coff + 2, &1u16.to_le_bytes());
    put(&mut file, coff + 16, &240u16.to_le_bytes());
    put(&mut file, coff + 18, &0x2022u16.to_le_bytes());
    let optional = coff + 20;
    put(&mut file, optional, &0x20Bu16.to_le_bytes());
    put(&mut file, optional + 24, &0x1_8000_0000u64.to_le_bytes());
    put(&mut file, optional + 32, &0x1000u32.to_le_bytes());
    put(&mut file, optional + 36, &0x200u32.to_le_bytes());
    put(&mut file, optional + 56, &0x2000u32.to_le_bytes());
    put(&mut file, optional + 60, &0x200u32.to_le_bytes());
    put(&mut file, optional + 68, &3u16.to_le_bytes());
    put(&mut file, optional + 108, &16u32.to_le_bytes());
    // the import directory is entry 1 of the data directories
    let directory = optional + 112 + 8;
    let descriptors = (imports.len() as u32 + 1) * 20;
    put(&mut file, directory, &RVA.to_le_bytes());
    put(&mut file, directory + 4, &descriptors.to_le_bytes());
    let section = optional + 240;
    put(&mut file, section, b".idata\0\0");
    put(&mut file, section + 8, &0x200u32.to_le_bytes());
    put(&mut file, section + 12, &RVA.to_le_bytes());
    put(&mut file, section + 16, &0x200u32.to_le_bytes());
    put(&mut file, section + 20, &(SECTION_AT as u32).to_le_bytes());
    put(&mut file, section + 36, &0x4000_0040u32.to_le_bytes());
    let mut at = descriptors as usize;
    for (n, name) in imports.iter().enumerate() {
        let name_at = at;
        put(&mut file, SECTION_AT + name_at, name.as_bytes());
        at += (name.len() + 2) & !1;
        let hint_at = at;
        put(&mut file, SECTION_AT + hint_at + 2, b"f\0");
        at += 4;
        let thunk_at = (at + 7) & !7;
        put(&mut file, SECTION_AT + thunk_at, &(RVA as u64 + hint_at as u64).to_le_bytes());
        at = thunk_at + 16;
        let descriptor = SECTION_AT + n * 20;
        put(&mut file, descriptor, &(RVA + thunk_at as u32).to_le_bytes());
        put(&mut file, descriptor + 12, &(RVA + name_at as u32).to_le_bytes());
        put(&mut file, descriptor + 16, &(RVA + thunk_at as u32).to_le_bytes());
    }
    file
}

#[test]
fn the_check_reads_the_imports_of_a_library_it_was_given() {
    let file = library_importing(&["KERNEL32.dll", "transcribe-ggml.dll"]);
    let imports = dub_core::compat::pe_imports(Path::new("x.dll"), &file).unwrap();
    assert_eq!(imports, ["KERNEL32.dll", "transcribe-ggml.dll"], "the builder makes a file the real reader reads");
}

#[test]
fn a_library_asking_for_ggml_by_the_common_name_fails_the_gate() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("stable-diffusion.dll"), library_importing(&["KERNEL32.dll", "ggml.dll"])).unwrap();
    std::fs::create_dir(folder.path().join("backends")).unwrap();
    std::fs::write(folder.path().join("backends").join("other.dll"), library_importing(&["ggml-base.dll"])).unwrap();
    let found = common_ggml_in(folder.path()).unwrap();
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found.iter().any(|line| line.ends_with("stable-diffusion.dll: ggml.dll")), "{found:?}");
    assert!(found.iter().any(|line| line.contains("other.dll") && line.ends_with("ggml-base.dll")), "{found:?}");
}

#[test]
fn a_library_with_ggml_inside_or_under_its_own_name_passes_the_gate() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("stable-diffusion.dll"), library_importing(&["KERNEL32.dll", "VCRUNTIME140.dll"])).unwrap();
    std::fs::write(folder.path().join("engine-b.dll"), library_importing(&["transcribe-ggml.dll", "transcribe-ggml-base.dll"])).unwrap();
    std::fs::write(folder.path().join("notes.txt"), "ggml.dll").unwrap();
    assert_eq!(common_ggml_in(folder.path()).unwrap(), Vec::<String>::new());
}

/// The release gate for the engine's real builds: `ART_STUDIO_GATE_ENGINE_DIRS` lists their unpacked folders
/// (separated as PATH is), `cargo test -p art-server -- --ignored own_ggml`.
#[test]
#[ignore = "needs the unpacked engine builds: ART_STUDIO_GATE_ENGINE_DIRS"]
fn the_engine_builds_ask_for_their_own_ggml() {
    let dirs = std::env::var_os("ART_STUDIO_GATE_ENGINE_DIRS").expect("ART_STUDIO_GATE_ENGINE_DIRS names the folders of the engine builds");
    for dir in std::env::split_paths(&dirs) {
        assert!(dir.is_dir(), "{} is not a folder", dir.display());
        assert_eq!(common_ggml_in(&dir).unwrap(), Vec::<String>::new(), "{}", dir.display());
    }
}

#[test]
fn the_local_joint_batch_build_uses_the_three_argument_log_abi() {
    assert_eq!(protocol_for("862b312"), Some("sdcpp-c-3"));
    assert_eq!(protocol_for("862b3120"), None);
    assert!(accepted().contains(&"1f496eb"));
    assert_eq!(protocol_for("1f496eb"), Some("sdcpp-c-3"));
    assert_eq!(protocol_for("1f496eb9337a6c90e01e6850206758eadd99f13d"), Some("sdcpp-c-3"));
    assert_eq!(protocol_for("1f496e"), None);
    assert_eq!(protocol_for("1f496eb0"), None);
    assert_eq!(protocol_for("532d2c1"), Some("sdcpp-c-1"));
}

#[test]
fn the_table_names_every_accepted_revision_and_marks_the_installed_one() {
    let table = table("1.0.0", Some(accepted()[0]));
    assert_eq!(table.len(), accepted().len());
    assert_eq!(table[0].role, "shipped");
    assert!(table[0].installed && !table[1].installed);
    assert!(table.iter().all(|row| row.program == "1.0.0"));
    assert!(super::table("1.0.0", None).iter().all(|row| !row.installed));
}

#[test]
fn an_update_is_taken_only_when_the_program_knows_its_revision() {
    let known = format!("https://github.com/timoncool/stable-diffusion.cpp/releases/download/engine-{0}/sd-{0}-win-vulkan-x64.zip", accepted()[0]);
    assert_eq!(update_allowed(&known).unwrap(), accepted()[0]);
    assert_eq!(update_allowed("https://github.com/x/y/releases/download/engine-1234abc/a.zip").unwrap_err(), "1234abc");
    assert_eq!(update_allowed("https://example.com/a.zip").unwrap_err(), "https://example.com/a.zip");
}
