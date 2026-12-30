//! Access token of a git forge (GitHub, Gitea) for the project module (modules/project, level 2: pull requests,
//! comments, issues). Kept in the system keychain (service `cadycam-forge`, one entry per host); in this process'
//! memory only when no keychain answers. The page reads it back to call the forge's REST API itself (the API answers
//! CORS, there is no HTTP client here); it is never written to a file or a log.

use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE: &str = "cadycam-forge";

static SESSION: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn with_session<R>(f: impl FnOnce(&mut HashMap<String, String>) -> R) -> R {
    let mut g = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

/// Host of a forge (`github.com`, `git.example.com:3000`): letters, digits, `.`, `-`, an optional port.
fn checked_host(host: &str) -> Result<String, String> {
    let h = host.trim().to_ascii_lowercase();
    let (name, port) = match h.split_once(':') {
        Some((n, p)) => (n, Some(p)),
        None => (h.as_str(), None),
    };
    let ok_name = !name.is_empty() && name.len() <= 253 && name.as_bytes()[0].is_ascii_alphanumeric() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    let ok_port = port.map_or(true, |p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()));
    if ok_name && ok_port {
        Ok(h)
    } else {
        Err("invalid host".into())
    }
}

fn checked_token(token: &str) -> Result<&str, String> {
    let t = token.trim();
    if t.is_empty() || t.len() > 1000 || !t.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("invalid token".into());
    }
    Ok(t)
}

fn entry(host: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, host).map_err(|e| e.to_string())
}

/// Stores the token of `host`; returns where it went: "keyring" or "session".
#[tauri::command]
pub fn forge_token_set(host: String, token: String) -> Result<String, String> {
    let h = checked_host(&host)?;
    let t = checked_token(&token)?;
    match entry(&h).and_then(|e| e.set_password(t).map_err(|e| e.to_string())) {
        Ok(()) => {
            with_session(|s| s.remove(&h));
            Ok("keyring".into())
        }
        Err(_) => {
            with_session(|s| s.insert(h, t.to_string()));
            Ok("session".into())
        }
    }
}

/// Token of `host` (session first, then keychain), or None.
#[tauri::command]
pub fn forge_token_get(host: String) -> Option<String> {
    let h = checked_host(&host).ok()?;
    with_session(|s| s.get(&h).cloned()).or_else(|| entry(&h).ok()?.get_password().ok())
}

#[tauri::command]
pub fn forge_token_forget(host: String) {
    if let Ok(h) = checked_host(&host) {
        with_session(|s| s.remove(&h));
        if let Ok(e) = entry(&h) {
            let _ = e.delete_credential();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_and_tokens() {
        assert_eq!(checked_host(" GitHub.com ").unwrap(), "github.com");
        assert!(checked_host("git.example.com:3000").is_ok());
        assert!(checked_host("../x").is_err());
        assert!(checked_host("a b").is_err());
        assert!(checked_host("h:").is_err());
        assert!(checked_token("github_pat_11AAA").is_ok());
        assert!(checked_token("a b").is_err());
        assert!(checked_token("").is_err());
    }
}
