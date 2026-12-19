use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};

const VERIFIER_PLAINTEXT: &str = "NODEPILOT_VAULT_V1_VERIFIED";

pub struct VaultState {
    key: Mutex<Option<Zeroizing<[u8; 32]>>>,
}

impl Default for VaultState {
    fn default() -> Self {
        Self {
            key: Mutex::new(None),
        }
    }
}

impl VaultState {
    pub fn is_unlocked(&self) -> bool {
        self.key
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    pub fn set_key(&self, key: Zeroizing<[u8; 32]>) -> AppResult<()> {
        let mut guard = self
            .key
            .lock()
            .map_err(|_| AppError::Crypto("Vault lock poisoned".into()))?;
        *guard = Some(key);
        Ok(())
    }

    pub fn lock(&self) {
        if let Ok(mut guard) = self.key.lock() {
            *guard = None;
        }
    }

    pub fn get_key(&self) -> AppResult<Zeroizing<[u8; 32]>> {
        let guard = self
            .key
            .lock()
            .map_err(|_| AppError::Crypto("Vault lock poisoned".into()))?;
        guard.clone().ok_or(AppError::VaultLocked)
    }
}

pub fn generate_salt() -> String {
    let mut salt = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    B64.encode(salt)
}

pub fn derive_master_key(password: &str, salt_b64: &str) -> AppResult<Zeroizing<[u8; 32]>> {
    let salt = B64
        .decode(salt_b64)
        .map_err(|e| AppError::Crypto(format!("Invalid salt encoding: {e}")))?;
    let mut out = Zeroizing::new([0u8; 32]);
    Argon2::default()
        .hash_password_into(password.as_bytes(), &salt, out.as_mut())
        .map_err(|e| AppError::Crypto(format!("Argon2 derivation failed: {e}")))?;
    Ok(out)
}

pub fn encrypt_string(key: &[u8; 32], plaintext: &str) -> AppResult<(String, String)> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| AppError::Crypto(format!("Cipher init failed: {e}")))?;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| AppError::Crypto(format!("Encryption failed: {e}")))?;
    Ok((B64.encode(ciphertext), B64.encode(nonce_bytes)))
}

pub fn decrypt_string(key: &[u8; 32], ct_b64: &str, nonce_b64: &str) -> AppResult<String> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| AppError::Crypto(format!("Cipher init failed: {e}")))?;
    let ct = B64
        .decode(ct_b64)
        .map_err(|e| AppError::Crypto(format!("Invalid ciphertext encoding: {e}")))?;
    let nonce_bytes = B64
        .decode(nonce_b64)
        .map_err(|e| AppError::Crypto(format!("Invalid nonce encoding: {e}")))?;
    if nonce_bytes.len() != 12 {
        return Err(AppError::Crypto("Invalid AES-GCM nonce length".into()));
    }
    let nonce = Nonce::from_slice(&nonce_bytes);
    let pt = cipher
        .decrypt(nonce, ct.as_ref())
        .map_err(|_| AppError::InvalidMasterPassword)?;
    String::from_utf8(pt).map_err(|e| AppError::Crypto(format!("UTF-8 decode failed: {e}")))
}

pub fn create_verifier(key: &[u8; 32]) -> AppResult<(String, String)> {
    encrypt_string(key, VERIFIER_PLAINTEXT)
}

pub fn verify_key(key: &[u8; 32], verifier_ct: &str, verifier_nonce: &str) -> AppResult<()> {
    let decrypted = decrypt_string(key, verifier_ct, verifier_nonce)?;
    if decrypted == VERIFIER_PLAINTEXT {
        Ok(())
    } else {
        Err(AppError::InvalidMasterPassword)
    }
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_vault_crypto() {
        let salt = generate_salt();
        let key = derive_master_key("super-secret-master-pass", &salt).unwrap();
        let (v_ct, v_nonce) = create_verifier(&key).unwrap();
        verify_key(&key, &v_ct, &v_nonce).unwrap();

        let wrong_key = derive_master_key("wrong-pass", &salt).unwrap();
        assert!(verify_key(&wrong_key, &v_ct, &v_nonce).is_err());

        let (ct, nonce) = encrypt_string(&key, "ssh-private-key-material").unwrap();
        let pt = decrypt_string(&key, &ct, &nonce).unwrap();
        assert_eq!(pt, "ssh-private-key-material");
    }
}
