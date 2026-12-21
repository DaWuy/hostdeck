//! Regression tests for the key decoder used by SSH connections and vault imports.
use russh::keys::decode_secret_key;

const PPK_V3: &str = include_str!("fixtures/id_rsa_3072.ppk");
const PPK_V3_ENCRYPTED: &str = include_str!("fixtures/id_rsa_3072_enc.ppk");
const PPK_V2: &str = include_str!("fixtures/id_rsa_3072.ppk2");
const PPK_V2_ENCRYPTED: &str = include_str!("fixtures/id_rsa_3072_enc.ppk2");

#[test]
fn reads_putty_v2_and_v3_with_and_without_passphrases() {
    let expected = decode_secret_key(PPK_V3, None).unwrap();
    for (content, passphrase) in [
        (PPK_V3, None),
        (PPK_V2, None),
        (PPK_V3_ENCRYPTED, Some("123")),
        (PPK_V2_ENCRYPTED, Some("123")),
    ] {
        let key = decode_secret_key(content, passphrase).unwrap();
        assert_eq!(key.public_key(), expected.public_key());
    }
}

#[test]
fn encrypted_putty_keys_require_the_correct_passphrase() {
    for content in [PPK_V2_ENCRYPTED, PPK_V3_ENCRYPTED] {
        assert!(decode_secret_key(content, None).is_err());
        assert!(decode_secret_key(content, Some("incorrect")).is_err());
    }
}

#[test]
fn openssh_keys_still_round_trip() {
    let original = decode_secret_key(PPK_V3, None).unwrap();
    let openssh = original
        .to_openssh(russh::keys::ssh_key::LineEnding::LF)
        .unwrap();
    let restored = decode_secret_key(&openssh, None).unwrap();
    assert_eq!(restored.public_key(), original.public_key());
}
