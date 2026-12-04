fn main() {
    tauri_build::build();

    let target = std::env::var("TARGET").expect("Cargo sets TARGET");
    if target.ends_with("-windows-msvc") {
        // Cargo's bins-only resource link does not reach the library's unit test executable.
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
        println!(
            "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' \
             name='Microsoft.Windows.Common-Controls' version='6.0.0.0' \
             processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
        // The application already embeds the manifest from Tauri's compiled resources.
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
}
