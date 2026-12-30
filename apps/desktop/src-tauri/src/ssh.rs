//! SSH key of the git dialog (modules/project/src/ui/SshKey.tsx): which key the system `ssh` would use, a new key
//! `~/.ssh/id_ed25519_cadycam` made with the system `ssh-keygen` (never over an existing file), a connection test
//! `ssh -T` to a forge or a NAS, and — on an explicit click only — a `Host` block of `~/.ssh/config` naming that key.
//! The private key stays in `~/.ssh`: nothing reads it here, only the `.pub` file is returned. Hosts and users are
//! checked with the same rules as git-setup.ts (no option can be slipped in).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// Key made by cadycam (file name in `~/.ssh`).
const CADYCAM_KEY: &str = "id_ed25519_cadycam";
/// Keys the system `ssh` tries by default, in its order.
const DEFAULT_KEYS: [&str; 3] = ["id_ed25519", "id_ecdsa", "id_rsa"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshStatus {
    /// `ssh` found (OpenSSH client; built into Windows 10 and later).
    ssh: bool,
    /// `ssh-keygen` found.
    keygen: bool,
    /// `~/.ssh/id_ed25519_cadycam` exists.
    cadycam_key: bool,
    /// A default key of ssh exists (`id_ed25519`, `id_ecdsa`, `id_rsa`).
    default_key: bool,
    /// File of the key shown (`~/.ssh/<name>`), its public key.
    key_file: Option<String>,
    public_key: Option<String>,
}

#[derive(Serialize)]
pub struct SshTest {
    code: i32,
    output: String,
}

fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let h = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let h = std::env::var_os("HOME");
    h.filter(|x| !x.is_empty()).map(PathBuf::from)
}

fn ssh_dir() -> Result<PathBuf, String> {
    home().map(|h| h.join(".ssh")).ok_or_else(|| "home folder not found".to_string())
}

/// Host name or IPv4 address: labels of letters, digits and `-` (not at their ends), 253 characters at most.
pub fn valid_host(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.split('.').all(|l| {
            let b = l.as_bytes();
            !b.is_empty() && b.len() <= 63 && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'-') && b[0] != b'-' && b[b.len() - 1] != b'-'
        })
}

/// User of an ssh address: `git`, or a plain name (letters, digits, `._-`, starting with a letter or a digit).
pub fn valid_user(u: &str) -> bool {
    let b = u.as_bytes();
    u == "git" || (!b.is_empty() && b.len() <= 32 && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(c)))
}

/// Comment of a new key (`user@machine`, a name): printable, no sign first, 100 characters at most.
fn valid_comment(c: &str) -> bool {
    !c.is_empty() && c.len() <= 100 && !c.starts_with('-') && c.chars().all(|x| x.is_ascii_alphanumeric() || " ._@+-".contains(x))
}

/// Key shown in the dialog among the files present: the cadycam key first, else the first default key of ssh.
pub fn key_choice(present: &[&str]) -> Option<&'static str> {
    std::iter::once(CADYCAM_KEY).chain(DEFAULT_KEYS).find(|k| present.contains(k))
}

/// Does `~/.ssh/config` already have a `Host` line naming exactly `host` (then it is never touched)?
pub fn has_host_block(config: &str, host: &str) -> bool {
    config.lines().any(|line| {
        let l = line.trim();
        let mut words = l.split(|c: char| c.is_whitespace() || c == '=').filter(|w| !w.is_empty());
        words.next().is_some_and(|k| k.eq_ignore_ascii_case("host")) && words.any(|w| w.eq_ignore_ascii_case(host))
    })
}

/// Block appended to `~/.ssh/config` (shown first in the dialog, same text as `sshConfigBlock` of git-setup.ts).
pub fn config_block(host: &str) -> String {
    format!("Host {host}\n  IdentityFile ~/.ssh/{CADYCAM_KEY}\n  IdentitiesOnly yes\n")
}

fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// The program can be started (found on the PATH), whatever its exit code.
fn found(program: &str, arg: &str) -> bool {
    quiet(Command::new(program).arg(arg)).output().is_ok()
}

fn read_pub(dir: &Path, key: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(format!("{key}.pub"))).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

#[tauri::command]
pub async fn ssh_status() -> Result<SshStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = ssh_dir()?;
        let present: Vec<&str> = std::iter::once(CADYCAM_KEY).chain(DEFAULT_KEYS).filter(|k| dir.join(k).is_file()).collect();
        let shown = key_choice(&present);
        Ok(SshStatus {
            ssh: found("ssh", "-V"),
            keygen: found("ssh-keygen", "-?"),
            cadycam_key: present.contains(&CADYCAM_KEY),
            default_key: DEFAULT_KEYS.iter().any(|k| present.contains(k)),
            key_file: shown.map(|k| format!("~/.ssh/{k}")),
            public_key: shown.and_then(|k| read_pub(&dir, k)),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Makes `~/.ssh/id_ed25519_cadycam` (ed25519, no passphrase) and returns its public key; refused when the file (or its
/// `.pub`) exists already: no key is ever overwritten.
#[tauri::command]
pub async fn ssh_create_key(comment: String) -> Result<String, String> {
    if !valid_comment(&comment) {
        return Err("comment refused".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = ssh_dir()?;
        let key = dir.join(CADYCAM_KEY);
        if key.exists() || dir.join(format!("{CADYCAM_KEY}.pub")).exists() {
            return Err(format!("{} exists already", key.display()));
        }
        if !dir.is_dir() {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
            }
        }
        let out = quiet(Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", comment.as_str(), "-f"]).arg(&key))
            .output()
            .map_err(|e| format!("ssh-keygen: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        read_pub(&dir, CADYCAM_KEY).ok_or_else(|| "public key not written".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `ssh -T user@host`: never asks anything (BatchMode), accepts the host key of a host seen for the first time only.
#[tauri::command]
pub async fn ssh_test(user: String, host: String, port: Option<u16>) -> Result<SshTest, String> {
    if !valid_user(&user) || !valid_host(&host) || port == Some(0) {
        return Err("ssh address refused".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let key = ssh_dir().ok().map(|d| d.join(CADYCAM_KEY)).filter(|k| k.is_file());
        let mut cmd = Command::new("ssh");
        cmd.args(["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10"]);
        if let Some(p) = port {
            cmd.arg("-p").arg(p.to_string());
        }
        if let Some(k) = key {
            cmd.arg("-i").arg(k);
        }
        cmd.arg(format!("{user}@{host}"));
        let out = quiet(&mut cmd).output().map_err(|e| format!("ssh: {e}"))?;
        let mut output = String::from_utf8_lossy(&out.stderr).into_owned();
        output.push_str(&String::from_utf8_lossy(&out.stdout));
        if let Some((cut, _)) = output.char_indices().nth(4000) {
            output.truncate(cut);
        }
        Ok(SshTest { code: out.status.code().unwrap_or(-1), output: output.trim().to_string() })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Appends the `Host` block of `host` to `~/.ssh/config` (explicit click in the dialog, block shown first). Nothing
/// is changed when the cadycam key is missing or the file names this host already (false then).
#[tauri::command]
pub async fn ssh_use_key(host: String) -> Result<bool, String> {
    if !valid_host(&host) {
        return Err("host refused".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = ssh_dir()?;
        if !dir.join(CADYCAM_KEY).is_file() {
            return Err("no cadycam key".into());
        }
        let path = dir.join("config");
        let current = std::fs::read_to_string(&path).unwrap_or_default();
        if has_host_block(&current, &host) {
            return Ok(false);
        }
        let sep = if current.is_empty() || current.ends_with('\n') { "" } else { "\n" };
        let next = format!("{current}{sep}\n# Added by cadycam\n{}", config_block(&host));
        std::fs::write(&path, next).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_and_users() {
        for h in ["github.com", "gitea.example.org", "nas", "192.168.1.20", "ssh.github.com", "a-b.c"] {
            assert!(valid_host(h), "{h}");
        }
        let long = "a".repeat(64);
        for h in ["", "-oProxyCommand=x", "a..b", ".a", "a.", "-a.com", "a-.com", "a b", "a@b", "a:22", "a/b", "h\n", "[::1]", long.as_str()] {
            assert!(!valid_host(h), "{h}");
        }
        assert!(valid_user("git"));
        assert!(valid_user("guillaume.s"));
        let long = "u".repeat(33);
        for u in ["", "-l", "a b", "a@b", "root;x", long.as_str()] {
            assert!(!valid_user(u), "{u}");
        }
        assert!(valid_comment("ana@atelier"));
        assert!(!valid_comment("-f"));
        assert!(!valid_comment("a\nb"));
    }

    #[test]
    fn key_shown() {
        assert_eq!(key_choice(&[]), None);
        assert_eq!(key_choice(&["id_rsa"]), Some("id_rsa"));
        assert_eq!(key_choice(&["id_rsa", "id_ed25519"]), Some("id_ed25519"));
        assert_eq!(key_choice(&["id_ed25519", CADYCAM_KEY]), Some(CADYCAM_KEY));
    }

    #[test]
    fn config_blocks() {
        let c = "Host *\n  ServerAliveInterval 60\n\nHost github.com gitlab.com\n  User git\n";
        assert!(has_host_block(c, "github.com"));
        assert!(has_host_block(c, "GITLAB.com"));
        assert!(!has_host_block(c, "codeberg.org"));
        assert!(!has_host_block("# Host codeberg.org\n", "codeberg.org"));
        assert!(has_host_block("host=nas\n", "nas"));
        assert!(!has_host_block("Hostname nas\n", "nas"));
        assert_eq!(config_block("nas"), "Host nas\n  IdentityFile ~/.ssh/id_ed25519_cadycam\n  IdentitiesOnly yes\n");
    }
}
