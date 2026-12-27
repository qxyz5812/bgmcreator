use std::sync::Mutex;

use keyring::{Entry, Error};
use serde::Serialize;

/// Stable credential slot (contract `ai-assistance.md` §2.1.2).
const SERVICE: &str = "com.okameinko.app";
const ACCOUNT: &str = "ai.provider";

const E_CREDENTIAL_UNAVAILABLE: &str = "E_CREDENTIAL_UNAVAILABLE";
const E_CREDENTIAL_INVALID: &str = "E_CREDENTIAL_INVALID";
const E_CREDENTIAL_FAILED: &str = "E_CREDENTIAL_FAILED";

/// Keyring calls block and Windows does not order concurrent calls, so every
/// credential operation runs on a blocking thread under this single lock.
static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());

/// Raw keyring access, injectable so command logic can be tested without OS credentials.
trait CredentialStore: Sync {
    fn load(&self) -> Result<String, Error>;
    fn save(&self, value: &str) -> Result<(), Error>;
    fn delete(&self) -> Result<(), Error>;
}

struct KeyringStore;

impl CredentialStore for KeyringStore {
    fn load(&self) -> Result<String, Error> {
        Entry::new(SERVICE, ACCOUNT)?.get_password()
    }

    fn save(&self, value: &str) -> Result<(), Error> {
        Entry::new(SERVICE, ACCOUNT)?.set_password(value)
    }

    fn delete(&self) -> Result<(), Error> {
        Entry::new(SERVICE, ACCOUNT)?.delete_credential()
    }
}

#[derive(PartialEq, Eq, Serialize)]
pub(super) struct ProviderApiKeyLoad {
    ok: bool,
    api_key: String,
    error: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(super) struct ProviderApiKeyResult {
    ok: bool,
    error: String,
}

fn load_failure() -> ProviderApiKeyLoad {
    ProviderApiKeyLoad {
        ok: false,
        api_key: String::new(),
        error: E_CREDENTIAL_FAILED.to_owned(),
    }
}

fn op_failure() -> ProviderApiKeyResult {
    ProviderApiKeyResult {
        ok: false,
        error: E_CREDENTIAL_FAILED.to_owned(),
    }
}

/// Map keyring errors to stable codes; platform error text is intentionally dropped.
fn credential_error_code(error: &Error) -> &'static str {
    match error {
        Error::NoStorageAccess(_) => E_CREDENTIAL_UNAVAILABLE,
        Error::TooLong(..) | Error::Invalid(..) | Error::BadEncoding(_) => E_CREDENTIAL_INVALID,
        Error::PlatformFailure(_) | Error::Ambiguous(_) | Error::NoEntry => E_CREDENTIAL_FAILED,
        _ => E_CREDENTIAL_FAILED,
    }
}

fn load_from(store: &dyn CredentialStore) -> ProviderApiKeyLoad {
    match store.load() {
        Ok(value) => ProviderApiKeyLoad {
            ok: true,
            api_key: value,
            error: String::new(),
        },
        Err(Error::NoEntry) => ProviderApiKeyLoad {
            ok: true,
            api_key: String::new(),
            error: String::new(),
        },
        Err(error) => ProviderApiKeyLoad {
            ok: false,
            api_key: String::new(),
            error: credential_error_code(&error).to_owned(),
        },
    }
}

fn save_to(store: &dyn CredentialStore, input: &str) -> ProviderApiKeyResult {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return ProviderApiKeyResult {
            ok: false,
            error: E_CREDENTIAL_INVALID.to_owned(),
        };
    }
    match store.save(trimmed) {
        Ok(()) => ProviderApiKeyResult {
            ok: true,
            error: String::new(),
        },
        Err(error) => ProviderApiKeyResult {
            ok: false,
            error: credential_error_code(&error).to_owned(),
        },
    }
}

fn delete_from(store: &dyn CredentialStore) -> ProviderApiKeyResult {
    match store.delete() {
        Ok(()) | Err(Error::NoEntry) => ProviderApiKeyResult {
            ok: true,
            error: String::new(),
        },
        Err(error) => ProviderApiKeyResult {
            ok: false,
            error: credential_error_code(&error).to_owned(),
        },
    }
}

async fn run_serial<T, F>(operation: F, fallback: T) -> T
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(move || {
        let _guard = CREDENTIAL_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        operation()
    })
    .await
    {
        Ok(response) => response,
        Err(_) => fallback,
    }
}

#[tauri::command]
pub(super) async fn load_provider_api_key() -> ProviderApiKeyLoad {
    run_serial(|| load_from(&KeyringStore), load_failure()).await
}

#[tauri::command]
pub(super) async fn save_provider_api_key(api_key: String) -> ProviderApiKeyResult {
    run_serial(move || save_to(&KeyringStore, &api_key), op_failure()).await
}

#[tauri::command]
pub(super) async fn delete_provider_api_key() -> ProviderApiKeyResult {
    run_serial(|| delete_from(&KeyringStore), op_failure()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy)]
    enum FakeFailure {
        NoEntry,
        NoStorageAccess,
        TooLong,
        Invalid,
        BadEncoding,
        PlatformFailure,
        Ambiguous,
    }

    impl FakeFailure {
        fn error(self) -> Error {
            match self {
                FakeFailure::NoEntry => Error::NoEntry,
                FakeFailure::NoStorageAccess => {
                    Error::NoStorageAccess(Box::new(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "locked platform detail",
                    )))
                }
                FakeFailure::TooLong => Error::TooLong("account".to_owned(), 10),
                FakeFailure::Invalid => Error::Invalid("account".to_owned(), "bad".to_owned()),
                FakeFailure::BadEncoding => Error::BadEncoding(vec![0xff]),
                FakeFailure::PlatformFailure => Error::PlatformFailure(Box::new(
                    std::io::Error::new(std::io::ErrorKind::Other, "platform detail secret-key"),
                )),
                FakeFailure::Ambiguous => Error::Ambiguous(Vec::new()),
            }
        }
    }

    struct FakeStore {
        value: Mutex<Option<String>>,
        load_failure: Option<FakeFailure>,
        save_failure: Option<FakeFailure>,
        delete_failure: Option<FakeFailure>,
        saved: Mutex<Vec<String>>,
    }

    impl FakeStore {
        fn new(value: Option<&str>) -> Self {
            Self {
                value: Mutex::new(value.map(str::to_owned)),
                load_failure: None,
                save_failure: None,
                delete_failure: None,
                saved: Mutex::new(Vec::new()),
            }
        }

        fn with_load_failure(failure: FakeFailure) -> Self {
            let mut store = Self::new(None);
            store.load_failure = Some(failure);
            store
        }

        fn with_save_failure(failure: FakeFailure) -> Self {
            let mut store = Self::new(None);
            store.save_failure = Some(failure);
            store
        }

        fn with_delete_failure(failure: FakeFailure) -> Self {
            let mut store = Self::new(None);
            store.delete_failure = Some(failure);
            store
        }

        fn saved_value(&self) -> Option<String> {
            self.value.lock().expect("value lock").clone()
        }
    }

    impl CredentialStore for FakeStore {
        fn load(&self) -> Result<String, Error> {
            if let Some(failure) = self.load_failure {
                return Err(failure.error());
            }
            match self.value.lock().expect("value lock").clone() {
                Some(value) => Ok(value),
                None => Err(Error::NoEntry),
            }
        }

        fn save(&self, value: &str) -> Result<(), Error> {
            if let Some(failure) = self.save_failure {
                return Err(failure.error());
            }
            self.value
                .lock()
                .expect("value lock")
                .replace(value.to_owned());
            self.saved
                .lock()
                .expect("saved lock")
                .push(value.to_owned());
            Ok(())
        }

        fn delete(&self) -> Result<(), Error> {
            if let Some(failure) = self.delete_failure {
                return Err(failure.error());
            }
            if self.value.lock().expect("value lock").take().is_none() {
                return Err(Error::NoEntry);
            }
            Ok(())
        }
    }

    #[test]
    fn constants_match_the_ipc_contract() {
        assert_eq!(SERVICE, "com.okameinko.app");
        assert_eq!(ACCOUNT, "ai.provider");
    }

    #[test]
    fn save_rejects_empty_and_whitespace_inputs() {
        for input in ["", "   ", "\t\n"] {
            let store = FakeStore::new(None);
            let response = save_to(&store, input);
            assert_eq!(
                response,
                ProviderApiKeyResult {
                    ok: false,
                    error: E_CREDENTIAL_INVALID.to_owned(),
                }
            );
            assert!(store.saved.lock().expect("saved lock").is_empty());
            assert_eq!(store.saved_value(), None);
        }
    }

    #[test]
    fn save_trims_before_writing_and_returns_only_status_fields() {
        let store = FakeStore::new(None);
        let response = save_to(&store, "  secret-value  ");
        assert_eq!(
            response,
            ProviderApiKeyResult {
                ok: true,
                error: String::new(),
            }
        );
        assert_eq!(store.saved_value().as_deref(), Some("secret-value"));
        assert_eq!(
            store.saved.lock().expect("saved lock").as_slice(),
            ["secret-value"]
        );
        let json = serde_json::to_value(&response).expect("serialize success response");
        assert_eq!(json, serde_json::json!({"ok": true, "error": ""}));
    }

    fn load_parts(response: &ProviderApiKeyLoad) -> (bool, &str, &str) {
        (
            response.ok,
            response.api_key.as_str(),
            response.error.as_str(),
        )
    }

    #[test]
    fn load_returns_the_stored_value_and_empty_for_no_entry() {
        let store = FakeStore::new(Some("stored-key"));
        assert_eq!(load_parts(&load_from(&store)), (true, "stored-key", ""));
        assert_eq!(
            load_parts(&load_from(&FakeStore::new(None))),
            (true, "", "")
        );
        assert_eq!(
            load_parts(&load_from(&FakeStore::with_load_failure(
                FakeFailure::NoEntry
            ))),
            (true, "", "")
        );
    }

    #[test]
    fn delete_removes_the_entry_and_is_idempotent_for_no_entry() {
        let store = FakeStore::new(Some("stored-key"));
        assert_eq!(
            delete_from(&store),
            ProviderApiKeyResult {
                ok: true,
                error: String::new(),
            }
        );
        assert_eq!(store.saved_value(), None);
        assert_eq!(
            delete_from(&store),
            ProviderApiKeyResult {
                ok: true,
                error: String::new(),
            }
        );
        assert_eq!(
            delete_from(&FakeStore::with_delete_failure(FakeFailure::NoEntry)),
            ProviderApiKeyResult {
                ok: true,
                error: String::new(),
            }
        );
    }

    #[test]
    fn maps_keyring_errors_to_the_stable_codes() {
        for (failure, code) in [
            (FakeFailure::NoStorageAccess, E_CREDENTIAL_UNAVAILABLE),
            (FakeFailure::TooLong, E_CREDENTIAL_INVALID),
            (FakeFailure::Invalid, E_CREDENTIAL_INVALID),
            (FakeFailure::BadEncoding, E_CREDENTIAL_INVALID),
            (FakeFailure::PlatformFailure, E_CREDENTIAL_FAILED),
            (FakeFailure::Ambiguous, E_CREDENTIAL_FAILED),
        ] {
            assert_eq!(credential_error_code(&failure.error()), code);
        }
    }

    #[test]
    fn load_failures_use_only_the_error_code_and_empty_key() {
        for (failure, code) in [
            (FakeFailure::NoStorageAccess, E_CREDENTIAL_UNAVAILABLE),
            (FakeFailure::TooLong, E_CREDENTIAL_INVALID),
            (FakeFailure::Invalid, E_CREDENTIAL_INVALID),
            (FakeFailure::BadEncoding, E_CREDENTIAL_INVALID),
            (FakeFailure::PlatformFailure, E_CREDENTIAL_FAILED),
            (FakeFailure::Ambiguous, E_CREDENTIAL_FAILED),
        ] {
            let response = load_from(&FakeStore::with_load_failure(failure));
            assert!(!response.ok);
            assert_eq!(response.api_key, "");
            assert_eq!(response.error, code);
            let json = serde_json::to_string(&response).expect("serialize load failure");
            assert_eq!(
                json,
                format!(r#"{{"ok":false,"api_key":"","error":"{code}"}}"#)
            );
            assert!(!json.contains("platform detail"));
            assert!(!json.contains("locked platform detail"));
        }
    }

    #[test]
    fn save_failures_never_echo_the_key_or_platform_error() {
        for failure in [
            FakeFailure::NoStorageAccess,
            FakeFailure::TooLong,
            FakeFailure::Invalid,
            FakeFailure::BadEncoding,
            FakeFailure::PlatformFailure,
            FakeFailure::Ambiguous,
        ] {
            let store = FakeStore::with_save_failure(failure);
            let response = save_to(&store, "  top-secret-key  ");
            assert!(!response.ok);
            assert_eq!(store.saved_value(), None);
            assert!(store.saved.lock().expect("saved lock").is_empty());
            let json = serde_json::to_string(&response).expect("serialize save failure");
            assert!(!json.contains("top-secret-key"));
            assert!(!json.contains("platform detail"));
            assert!(!json.contains("locked platform detail"));
            assert_eq!(
                json,
                format!(r#"{{"ok":false,"error":"{}"}}"#, response.error)
            );
        }
    }

    #[test]
    fn delete_failures_are_mapped_without_platform_text() {
        for (failure, code) in [
            (FakeFailure::NoStorageAccess, E_CREDENTIAL_UNAVAILABLE),
            (FakeFailure::TooLong, E_CREDENTIAL_INVALID),
            (FakeFailure::Invalid, E_CREDENTIAL_INVALID),
            (FakeFailure::BadEncoding, E_CREDENTIAL_INVALID),
            (FakeFailure::PlatformFailure, E_CREDENTIAL_FAILED),
            (FakeFailure::Ambiguous, E_CREDENTIAL_FAILED),
        ] {
            let response = delete_from(&FakeStore::with_delete_failure(failure));
            assert!(!response.ok);
            assert_eq!(response.error, code);
            let json = serde_json::to_string(&response).expect("serialize delete failure");
            assert_eq!(json, format!(r#"{{"ok":false,"error":"{code}"}}"#));
            assert!(!json.contains("platform detail"));
        }
    }
}
