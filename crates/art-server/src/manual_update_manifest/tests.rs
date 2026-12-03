use serde_json::{Value, json};

use super::*;
use crate::families::test_signature;

const RELEASE: &str = "1.2.3";
const ASSETS: &[(Profile, &str, &str)] = &[
    (Profile::WindowsPortableX64, "windows-portable-x86_64", "Art-Studio-1.2.3-portable-windows-x64.zip"),
    (Profile::LinuxDebX64, "linux-deb-x86_64", "Art-Studio-1.2.3-linux-amd64-experimental.deb"),
    (Profile::LinuxAppImageX64, "linux-appimage-x86_64", "Art-Studio-1.2.3-linux-x86_64-experimental.AppImage"),
    (Profile::MacDmgArm64, "macos-dmg-aarch64", "Art-Studio_1.2.3_aarch64.dmg"),
];

fn fixture() -> Value {
    let signature = test_signature(b"inert package bytes");
    let packages: Vec<_> = ASSETS.iter().map(|(_, profile, file)| {
        json!({
            "profile": profile,
            "file": file,
            "url": format!("https://github.com/timoncool/art-studio/releases/download/v1.2.3/{file}"),
            "bytes": 19,
            "sha256": "0123456789abcdef".repeat(4),
            "signature": signature,
        })
    }).collect();
    json!({"schema": 1, "version": RELEASE, "packages": packages})
}

fn select_signed(document: &Value, release: &str, profile: Profile) -> Result<Option<Package>, ManifestError> {
    let bytes = serde_json::to_vec(document).unwrap();
    select(&bytes, test_signature(&bytes).as_bytes(), release, profile)
}

#[test]
fn selects_each_exact_profile_and_returns_none_when_absent() {
    let mut document = fixture();
    for (index, &(profile, _, file)) in ASSETS.iter().enumerate() {
        let package = select_signed(&document, RELEASE, profile).unwrap().unwrap();
        let record = &document["packages"][index];
        assert_eq!(package.file, file);
        assert_eq!(package.url.as_str(), record["url"].as_str().unwrap());
        assert_eq!(package.bytes, 19);
        assert_eq!(package.sha256, record["sha256"].as_str().unwrap());
        assert_eq!(package.signature, record["signature"].as_str().unwrap());
    }

    document["packages"].as_array_mut().unwrap().remove(1);
    assert_eq!(select_signed(&document, RELEASE, Profile::LinuxDebX64), Ok(None));
}

#[test]
fn verifies_exact_bytes_before_parsing() {
    let mut bytes = serde_json::to_vec(&fixture()).unwrap();
    let signature = test_signature(&bytes);
    bytes[0] = b'!';
    assert_eq!(
        select(&bytes, signature.as_bytes(), RELEASE, Profile::LinuxDebX64),
        Err(ManifestError::UntrustedSignature),
    );
    assert!(matches!(
        select(&bytes, test_signature(&bytes).as_bytes(), RELEASE, Profile::LinuxDebX64),
        Err(ManifestError::InvalidMetadata(_)),
    ));
}

#[test]
fn refuses_wrong_schema_or_release() {
    let mut document = fixture();
    assert_eq!(select_signed(&document, "1.2.4", Profile::LinuxDebX64), Err(ManifestError::ReleaseMismatch));
    assert_eq!(select_signed(&document, "1.2.3+rebuild", Profile::LinuxDebX64), Err(ManifestError::ReleaseMismatch));
    document["schema"] = json!(2);
    assert_eq!(select_signed(&document, RELEASE, Profile::LinuxDebX64), Err(ManifestError::UnsupportedSchema(2)));
}

#[test]
fn refuses_invalid_metadata_in_unselected_records() {
    for (field, value) in [
        ("bytes", json!(0)),
        ("bytes", json!(-1)),
        ("bytes", json!(1.5)),
        ("sha256", json!("a".repeat(63))),
        ("sha256", json!("A".repeat(64))),
        ("sha256", json!("g".repeat(64))),
        ("signature", json!("")),
        ("signature", json!("???")),
        ("signature", json!("dGV4dA==")),
        ("signature", json!("/w==")),
    ] {
        let mut document = fixture();
        document["packages"][0][field] = value;
        assert!(matches!(
            select_signed(&document, RELEASE, Profile::LinuxDebX64),
            Err(ManifestError::InvalidMetadata(_)),
        ), "accepted invalid {field}");
    }
}

#[test]
fn binds_asset_name_and_url_to_its_release_and_profile() {
    let document = fixture();
    let profile = Profile::WindowsPortableX64;
    let url = document["packages"][0]["url"].as_str().unwrap();
    for wrong_url in [
        url.replace("https:", "http:"),
        url.replace("github.com", "example.com"),
        url.replace("github.com", "user:pass@github.com"),
        url.replace("github.com", "github.com:444"),
        url.replace("timoncool", "another-owner"),
        url.replace("/v1.2.3/", "/v1.2.4/"),
        url.replace("/v1.2.3/", "/v1.2.3/extra/../"),
        url.replace(ASSETS[0].2, ASSETS[1].2),
        format!("{url}?download=1"),
        format!("{url}#asset"),
    ] {
        let mut document = document.clone();
        document["packages"][0]["url"] = json!(wrong_url);
        assert_eq!(select_signed(&document, RELEASE, profile), Err(ManifestError::PackageMismatch(profile)), "{wrong_url}");
    }
    for wrong_file in [ASSETS[1].2, "Art-Studio-1.2.4-portable-windows-x64.zip"] {
        let mut document = document.clone();
        document["packages"][0]["file"] = json!(wrong_file);
        document["packages"][0]["url"] = json!(url.replace(ASSETS[0].2, wrong_file));
        assert_eq!(select_signed(&document, RELEASE, profile), Err(ManifestError::PackageMismatch(profile)));
    }
}

#[test]
fn binds_build_metadata_to_the_packagers_canonical_url() {
    let version = "1.2.3-rc.1+build.7";
    let file = "Art-Studio-1.2.3-rc.1+build.7-portable-windows-x64.zip";
    let url = concat!(
        "https://github.com/timoncool/art-studio/releases/download/v1.2.3-rc.1%2Bbuild.7/",
        "Art-Studio-1.2.3-rc.1%2Bbuild.7-portable-windows-x64.zip",
    );
    let profile = Profile::WindowsPortableX64;
    let mut record = fixture()["packages"][0].clone();
    record["file"] = json!(file);
    record["url"] = json!(url);
    let mut document = json!({"schema": 1, "version": version, "packages": [record]});

    let package = select_signed(&document, version, profile).unwrap().unwrap();
    assert_eq!(package.file, file);
    assert_eq!(package.url.as_str(), url);

    for wrong_url in [
        url.replacen("%2B", "+", 1),
        url.replace("Art-Studio-1.2.3-rc.1%2B", "Art-Studio-1.2.3-rc.1+"),
        url.replace("%2B", "%2b"),
    ] {
        document["packages"][0]["url"] = json!(wrong_url);
        assert_eq!(
            select_signed(&document, version, profile),
            Err(ManifestError::PackageMismatch(profile)),
        );
    }
}

#[test]
fn refuses_duplicate_profiles_even_after_a_match() {
    let mut document = fixture();
    let packages = document["packages"].as_array_mut().unwrap();
    packages.push(packages[1].clone());
    assert!(matches!(
        select_signed(&document, RELEASE, Profile::WindowsPortableX64),
        Err(ManifestError::InvalidMetadata(detail)) if detail.starts_with("duplicate profile"),
    ));
}

#[test]
fn enforces_metadata_limits_and_checks_manifest_signature_format() {
    let profile = Profile::LinuxDebX64;
    let mut document = fixture();
    let mut package_signature = document["packages"][1]["signature"].as_str().unwrap().to_owned();
    package_signature.push_str(&" ".repeat(MAX_SIGNATURE_BYTES - package_signature.len()));
    document["packages"][1]["signature"] = json!(package_signature);
    let mut bytes = serde_json::to_vec(&document).unwrap();
    bytes.resize(MAX_MANIFEST_BYTES, b' ');
    let mut signature = test_signature(&bytes).into_bytes();
    signature.resize(MAX_SIGNATURE_BYTES, b' ');
    assert!(select(&bytes, &signature, RELEASE, profile).unwrap().is_some());

    signature.push(b' ');
    assert!(matches!(select(&bytes, &signature, RELEASE, profile), Err(ManifestError::InvalidMetadata(detail)) if detail.contains("manifest signature exceeds")));
    signature.pop();
    bytes.push(b' ');
    assert!(matches!(select(&bytes, &signature, RELEASE, profile), Err(ManifestError::InvalidMetadata(detail)) if detail.contains("manifest exceeds")));
    bytes.pop();
    assert!(matches!(select(&bytes, b"???", RELEASE, profile), Err(ManifestError::InvalidMetadata(_))));

    package_signature.push(' ');
    document["packages"][1]["signature"] = json!(package_signature);
    assert!(matches!(select_signed(&document, RELEASE, profile), Err(ManifestError::InvalidMetadata(detail)) if detail.contains("package signature exceeds")));
}

#[test]
fn accepts_only_the_v1_object_shape() {
    for bytes in [
        br#"[1,"1.2.3",[]]"#.as_slice(),
        br#"{"schema":1,"version":"1.2.3","packages":[],"extra":true}"#,
        br#"{"schema":1,"schema":1,"version":"1.2.3","packages":[]}"#,
        br#"{"schema":1,"version":"1.2.3","packages":[["linux-deb-x86_64","file","url",1,"sha","sig"]]}"#,
    ] {
        assert!(matches!(
            select(bytes, test_signature(bytes).as_bytes(), RELEASE, Profile::LinuxDebX64),
            Err(ManifestError::InvalidMetadata(_)),
        ));
    }
}
