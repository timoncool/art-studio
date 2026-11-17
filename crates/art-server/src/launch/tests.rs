use super::*;

fn place(exe: &str) -> Place {
    classify(Path::new(exe), &[PathBuf::from("C:/Users/me/AppData/Local/Temp"), PathBuf::from("/tmp")])
}

#[test]
fn an_installed_program_is_normal() {
    assert_eq!(place("C:/Program Files/Art Studio/art-studio.exe"), Place::Normal);
    assert_eq!(place("F:/AI/Art Studio/art-studio.exe"), Place::Normal);
    assert_eq!(place("/home/me/art-studio/art-studio"), Place::Normal);
}

#[test]
fn a_program_in_the_temporary_folder_is_told_so() {
    assert_eq!(place("C:/Users/me/AppData/Local/Temp/art-studio/art-studio.exe"), Place::Temp);
    assert_eq!(place("/tmp/build/art-studio"), Place::Temp);
    assert_eq!(place("/private/var/folders/ab/AppTranslocation/1234/d/Art Studio.app/Contents/MacOS/art-studio"), Place::Temp);
}

#[test]
fn a_program_opened_inside_an_archive_is_told_so() {
    for exe in [
        "C:/Users/me/AppData/Local/Temp/Temp1_art-studio-1.0.0.zip/art-studio.exe",
        "C:/Users/me/AppData/Local/Temp/Temp12_portable.zip/Art Studio/art-studio.exe",
        "C:/Users/me/AppData/Local/Temp/7zO4F2A1B3C/art-studio.exe",
        "C:/Users/me/AppData/Local/Temp/Rar$EXa12345.678/art-studio.exe",
    ] {
        assert_eq!(place(exe), Place::Archive, "{exe}");
    }
}

#[test]
fn a_folder_named_like_an_archive_outside_the_temporary_folder_is_not_one() {
    assert_eq!(place("D:/Downloads/Temp1_art-studio.zip/art-studio.exe"), Place::Normal);
}

#[test]
fn an_appimage_mount_is_not_a_temporary_launch() {
    assert_eq!(place("/tmp/.mount_ArtStuXyz/usr/bin/art-studio"), Place::Normal);
}

#[test]
fn a_root_like_temporary_folder_is_never_a_reason() {
    assert_eq!(classify(Path::new("C:/art-studio/art-studio.exe"), &[PathBuf::from("C:/")]), Place::Normal);
    assert_eq!(classify(Path::new("C:/art-studio/art-studio.exe"), &[PathBuf::new()]), Place::Normal);
}
