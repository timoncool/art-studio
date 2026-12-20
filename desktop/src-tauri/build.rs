fn main() {
    tauri_build::build();

    let target = std::env::var("TARGET").expect("Cargo sets TARGET");
    if target.ends_with("-windows-msvc") {
        // Tauri links resource.lib (including RT_MANIFEST) into both the desktop
        // binary and its test harness. A second linker manifest causes CVT1100.
        println!("cargo:rustc-link-arg=/MANIFEST:NO");
    }
}
