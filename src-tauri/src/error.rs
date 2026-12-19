use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Vault is locked. Please unlock with your master password.")]
    VaultLocked,

    #[error("Vault is already initialized.")]
    VaultAlreadyInitialized,

    #[error("Vault is not initialized yet.")]
    VaultNotInitialized,

    #[error("Invalid master password.")]
    InvalidMasterPassword,

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Host key verification required: {0}")]
    HostKeyUntrusted(String),

    #[error("SSH error: {0}")]
    Ssh(String),

    #[error("AI error: {0}")]
    Ai(String),

    #[error("SFTP error: {0}")]
    Sftp(String),

    #[error("Database error: {0}")]
    Db(String),

    #[error("Crypto error: {0}")]
    Crypto(String),

    #[error("I/O error: {0}")]
    Io(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        AppError::Db(err.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::ser::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
