//! The catalogue carries engine builds, programs every user runs, so a document is taken only with a minisign
//! signature of the program's updater key (`desktop/src-tauri/tauri.conf.json`), in the form `tauri signer sign`
//! writes: the base64 of the signature file. The same check as YuE2 Studio's `components.rs`.

use std::io::Read;

use minisign_verify::{PublicKey, Signature};
use sha2::{Digest, Sha256};

use super::doc::Refused;

/// The minisign keys the program's updater already trusts. A new key is added here in a release signed with the
/// old one, before documents move to it.
const PUBLIC_KEYS: &[&str] = &["RWSgLLKwY3e6P4AKZcGyD9Bg5wERPJ5LzwXr1cxn2GPZesgVtPlSUPBB"];
const MAX_SIGNATURE_BYTES: usize = 16 * 1024;

pub(crate) fn check(text: &[u8], signed: &[u8]) -> Result<(), Refused> {
    let signature = decode_signature(signed)?;
    let signed = keys()?.iter().any(|key| key.verify(text, &signature, false).is_ok());
    if signed {
        Ok(())
    } else {
        Err(Refused { code: "signature_mismatch", detail: "the document is not signed with the program's key, or was changed after signing".into() })
    }
}

#[allow(dead_code)]
pub(crate) fn check_package_bytes<R: Read>(
    input: R,
    expected_bytes: u64,
    expected_sha256: &str,
    detached_signature: &[u8],
) -> Result<(), Refused> {
    let read_limit = expected_bytes.checked_add(1).ok_or_else(|| Refused {
        code: "size_mismatch",
        detail: "the signed package size cannot be checked for trailing bytes".into(),
    })?;
    if expected_sha256.len() != 64
        || !expected_sha256.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(Refused {
            code: "hash_mismatch",
            detail: "the signed package SHA-256 is not 64 lowercase hexadecimal digits".into(),
        });
    }

    let signature = decode_signature(detached_signature)?;
    let keys = keys()?;
    let mut verifiers = Vec::new();
    for key in &keys {
        match key.verify_stream(&signature) {
            Ok(verifier) => verifiers.push(verifier),
            Err(minisign_verify::Error::UnexpectedKeyId) => continue,
            Err(error) => {
                return Err(Refused {
                    code: "signature_mismatch",
                    detail: format!("the package signature cannot be streamed: {error}"),
                });
            }
        }
    }
    if verifiers.is_empty() {
        return Err(Refused {
            code: "signature_mismatch",
            detail: "the package signature does not name a trusted updater key".into(),
        });
    }

    let mut input = input.take(read_limit);
    let mut sha256 = Sha256::new();
    let mut buffer = [0; 16 * 1024];
    loop {
        let read = input.read(&mut buffer).map_err(|error| Refused {
            code: "package_io",
            detail: format!("the staged package could not be read: {error}"),
        })?;
        if read == 0 {
            break;
        }
        let chunk = &buffer[..read];
        sha256.update(chunk);
        for verifier in &mut verifiers {
            verifier.update(chunk);
        }
    }

    let actual_bytes = read_limit - input.limit();
    if actual_bytes != expected_bytes {
        return Err(Refused {
            code: "size_mismatch",
            detail: format!("read {actual_bytes} package bytes, expected {expected_bytes}"),
        });
    }
    let actual_sha256: String = sha256.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    if actual_sha256 != expected_sha256 {
        return Err(Refused {
            code: "hash_mismatch",
            detail: format!("the package SHA-256 is {actual_sha256}, expected {expected_sha256}"),
        });
    }
    if !verifiers.iter_mut().any(|verifier| verifier.finalize().is_ok()) {
        return Err(Refused {
            code: "signature_mismatch",
            detail: "the package signature does not verify with the program's updater key".into(),
        });
    }
    Ok(())
}

fn decode_signature(signed: &[u8]) -> Result<Signature, Refused> {
    use base64::Engine;
    let signed = signed.trim_ascii();
    if signed.len() > MAX_SIGNATURE_BYTES {
        return Err(Refused {
            code: "unsigned",
            detail: format!("the encoded signature exceeds {MAX_SIGNATURE_BYTES} bytes"),
        });
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(signed)
        .map_err(|error| Refused { code: "unsigned", detail: format!("the signature is not base64: {error}") })?;
    let decoded = std::str::from_utf8(&decoded).map_err(|_| Refused { code: "unsigned", detail: "the signature is not text".into() })?;
    Signature::decode(decoded).map_err(|error| Refused { code: "unsigned", detail: format!("the signature is not read: {error}") })
}

fn keys() -> Result<Vec<PublicKey>, Refused> {
    let keys = PUBLIC_KEYS.iter().copied();
    #[cfg(test)]
    let test_key = testing::pair().pk.to_base64();
    #[cfg(test)]
    let keys = keys.chain([test_key.as_str()]);
    keys.map(|key| PublicKey::from_base64(key).map_err(|error| Refused {
        code: "signature_mismatch",
        detail: format!("a trusted updater key cannot be read: {error}"),
    })).collect()
}

/// A key the tests make once and sign their documents with.
#[cfg(test)]
pub(crate) mod testing {
    use std::sync::OnceLock;

    pub(crate) fn pair() -> &'static minisign::KeyPair {
        static PAIR: OnceLock<minisign::KeyPair> = OnceLock::new();
        PAIR.get_or_init(|| minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).expect("a test key"))
    }

    /// The signature of `text` as `tauri signer sign` writes it.
    pub(crate) fn sign(text: &[u8]) -> String {
        use base64::Engine;
        let signed = minisign::sign(Some(&pair().pk), &pair().sk, std::io::Cursor::new(text), None, None).expect("signed");
        base64::engine::general_purpose::STANDARD.encode(signed.into_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{check_package_bytes, testing, Digest, Sha256};

    fn sha256(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn manual_update_package_bytes_accepts_a_signed_package() {
        let package = vec![0x42; 40 * 1024];
        let signature = testing::sign(&package);
        check_package_bytes(&package[..], package.len() as u64, &sha256(&package), signature.as_bytes())
            .expect("the signed package verifies across multiple reads");
    }

    #[test]
    fn manual_update_package_bytes_refuses_changes_even_with_matching_hash() {
        let signature = testing::sign(b"package");
        let changed = b"Package";
        let refusal = check_package_bytes(&changed[..], changed.len() as u64, &sha256(changed), signature.as_bytes())
            .expect_err("a matching hash does not authenticate changed bytes");
        assert_eq!(refusal.code, "signature_mismatch");
    }

    #[test]
    fn manual_update_package_bytes_refuses_a_wrong_hash_even_with_valid_signature() {
        let package = b"package";
        let signature = testing::sign(package);
        let refusal = check_package_bytes(&package[..], package.len() as u64, &sha256(b"Package"), signature.as_bytes())
            .expect_err("a valid signature does not override the expected hash");
        assert_eq!(refusal.code, "hash_mismatch");
    }

    #[test]
    fn manual_update_package_bytes_refuses_short_and_overlong_inputs() {
        let package = b"package";
        let signature = testing::sign(package);
        let hash = sha256(package);
        for (mut input, unread) in [
            (&package[..package.len() - 1], &b""[..]),
            (&b"package plus trailing bytes"[..], &b"plus trailing bytes"[..]),
        ] {
            let refusal = check_package_bytes(&mut input, package.len() as u64, &hash, signature.as_bytes())
                .expect_err("the package must match the signed size exactly");
            assert_eq!(refusal.code, "size_mismatch");
            assert_eq!(input, unread);
        }
    }

    #[test]
    fn manual_update_package_bytes_refuses_an_untrusted_key() {
        use base64::Engine;

        let package = b"package";
        let key = minisign::KeyPair::generate_unencrypted_keypair(minisign::KeyAlgorithm::Ed25519).expect("an untrusted test key");
        let signature = minisign::sign(Some(&key.pk), &key.sk, &package[..], None, None).expect("signed");
        let signature = base64::engine::general_purpose::STANDARD.encode(signature.into_string());
        let refusal = check_package_bytes(&package[..], package.len() as u64, &sha256(package), signature.as_bytes())
            .expect_err("a signature from an untrusted key must not verify");
        assert_eq!(refusal.code, "signature_mismatch");
    }
}
