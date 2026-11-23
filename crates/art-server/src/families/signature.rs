//! The catalogue carries engine builds, programs every user runs, so a document is taken only with a minisign
//! signature of the program's updater key (`desktop/src-tauri/tauri.conf.json`), in the form `tauri signer sign`
//! writes: the base64 of the signature file. The same check as YuE2 Studio's `components.rs`.

use super::doc::Refused;

/// The minisign keys the program's updater already trusts. A new key is added here in a release signed with the
/// old one, before documents move to it.
const PUBLIC_KEYS: &[&str] = &["RWSgLLKwY3e6P4AKZcGyD9Bg5wERPJ5LzwXr1cxn2GPZesgVtPlSUPBB"];

pub(crate) fn check(text: &[u8], signed: &[u8]) -> Result<(), Refused> {
    use base64::Engine;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(signed.trim_ascii())
        .map_err(|error| Refused { code: "unsigned", detail: format!("the signature is not base64: {error}") })?;
    let decoded = std::str::from_utf8(&decoded).map_err(|_| Refused { code: "unsigned", detail: "the signature is not text".into() })?;
    let signature = minisign_verify::Signature::decode(decoded).map_err(|error| Refused { code: "unsigned", detail: format!("the signature is not read: {error}") })?;
    let signed = keys().iter().any(|key| minisign_verify::PublicKey::from_base64(key).is_ok_and(|key| key.verify(text, &signature, false).is_ok()));
    if signed {
        Ok(())
    } else {
        Err(Refused { code: "signature_mismatch", detail: "the document is not signed with the program's key, or was changed after signing".into() })
    }
}

#[cfg(not(test))]
fn keys() -> Vec<String> {
    PUBLIC_KEYS.iter().map(|key| key.to_string()).collect()
}

#[cfg(test)]
fn keys() -> Vec<String> {
    PUBLIC_KEYS.iter().map(|key| key.to_string()).chain([testing::pair().pk.to_base64()]).collect()
}

/// A key the tests make once and sign their documents with.
#[cfg(test)]
pub(crate) mod testing {
    use std::sync::OnceLock;

    pub(crate) fn pair() -> &'static minisign::KeyPair {
        static PAIR: OnceLock<minisign::KeyPair> = OnceLock::new();
        PAIR.get_or_init(|| minisign::KeyPair::generate_unencrypted_keypair().expect("a test key"))
    }

    /// The signature of `text` as `tauri signer sign` writes it.
    pub(crate) fn sign(text: &[u8]) -> String {
        use base64::Engine;
        let signed = minisign::sign(Some(&pair().pk), &pair().sk, std::io::Cursor::new(text), None, None).expect("signed");
        base64::engine::general_purpose::STANDARD.encode(signed.into_string())
    }
}
