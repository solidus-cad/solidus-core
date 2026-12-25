//! DNC / network sending of machine programs (CAM workbench, desktop only).
//!
//! Destinations are registered in `dnc.json` (settings folder), never in a document. The file holds no secret:
//! passwords never go through this structure (system keychain, or process memory when it is unavailable). The page only names a destination by
//! its identifier. Four kinds: `folder` (mounted network share, UNC path), `ftp` (FTP, or FTPS with explicit TLS),
//! `sftp` (SSH, password or private key file, host key fingerprint accepted once by the user and kept in the destination)
//! and `serial` (RS-232 drip feed to an older control: one program at a time, XON/XOFF or RTS/CTS, progress and cancel).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const FILE: &str = "dnc.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Destination {
    #[serde(default)]
    pub id: String,
    pub label: String,
    /// "folder", "ftp", "sftp" or "serial".
    pub kind: String,
    /// Absolute folder (kind folder).
    #[serde(default)]
    pub path: String,
    /// Host name or address (kinds ftp, sftp).
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub remote_dir: String,
    /// Explicit TLS (kind ftp).
    #[serde(default)]
    pub tls: bool,
    /// Replace files that already exist.
    #[serde(default)]
    pub overwrite: bool,
    /// Private key file on this computer (kind sftp; empty = password authentication). Its passphrase, if any, is the
    /// destination secret (keychain), like a password.
    #[serde(default)]
    pub key_path: String,
    /// Accepted SHA-256 fingerprint of the server host key, `SHA256:…` (kind sftp; empty = none accepted yet).
    #[serde(default)]
    pub host_key: String,
    /// Serial port (kind serial): `/dev/ttyUSB0`, `COM3`.
    pub device: String,
    /// Baud rate (kind serial).
    pub baud: u32,
    /// 7 or 8.
    pub data_bits: u8,
    /// "none", "even" or "odd".
    pub parity: String,
    /// 1 or 2.
    pub stop_bits: u8,
    /// "xonxoff" (software, handled here so that progress, pause and cancel stay visible), "rtscts" (hardware) or "none".
    pub flow: String,
    /// End of line sent: "crlf" or "lf".
    pub eol: String,
    /// Pause after each line (ms), for controls without flow control.
    pub line_delay_ms: u32,
    /// Number of NUL characters sent before the program (tape leader; 0 = none).
    pub leader: u32,
    /// The program starts and ends with a `%` line (added when absent).
    pub percent: bool,
}

impl Default for Destination {
    fn default() -> Self {
        Destination {
            id: String::new(),
            label: String::new(),
            kind: String::new(),
            path: String::new(),
            host: String::new(),
            port: 0,
            user: String::new(),
            remote_dir: String::new(),
            tls: false,
            overwrite: false,
            key_path: String::new(),
            host_key: String::new(),
            device: String::new(),
            baud: 9600,
            data_bits: 7,
            parity: "even".into(),
            stop_bits: 2,
            flow: "xonxoff".into(),
            eol: "crlf".into(),
            line_delay_ms: 0,
            leader: 0,
            percent: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DncFile {
    pub name: String,
    pub text: String,
}

fn store(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join(FILE))
}

fn load(app: &AppHandle) -> Vec<Destination> {
    store(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(app: &AppHandle, list: &[Destination]) -> Result<(), String> {
    let path = store(app).ok_or("dossier des réglages introuvable")?;
    std::fs::write(path, serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Checked, trimmed destination (without identifier generation).
fn checked(d: &Destination) -> Result<Destination, String> {
    let mut d = d.clone();
    d.label = d.label.trim().chars().take(60).collect();
    if d.label.is_empty() {
        return Err("libellé manquant".into());
    }
    match d.kind.as_str() {
        "folder" => {
            d.path = d.path.trim().to_string();
            if !Path::new(&d.path).is_absolute() {
                return Err("le dossier doit être un chemin absolu".into());
            }
            if !Path::new(&d.path).is_dir() {
                return Err(format!("dossier introuvable : {}", d.path));
            }
        }
        "ftp" | "sftp" => {
            d.host = d.host.trim().to_string();
            if d.host.is_empty() || d.host.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err("hôte manquant ou invalide".into());
            }
            if d.port == 0 {
                return Err("port invalide (1 à 65535)".into());
            }
            d.user = d.user.trim().to_string();
            d.remote_dir = d.remote_dir.trim().to_string();
            if d.remote_dir.chars().any(|c| c.is_control()) {
                return Err("dossier distant invalide".into());
            }
            if d.kind == "sftp" {
                if d.user.is_empty() || d.user.chars().any(|c| c.is_whitespace() || c.is_control()) {
                    return Err("utilisateur manquant ou invalide".into());
                }
                d.key_path = d.key_path.trim().to_string();
                if !d.key_path.is_empty() {
                    if !Path::new(&d.key_path).is_absolute() {
                        return Err("la clé privée doit être un chemin absolu".into());
                    }
                    if !Path::new(&d.key_path).is_file() {
                        return Err(format!("clé privée introuvable : {}", d.key_path));
                    }
                }
                d.host_key = d.host_key.trim().to_string();
                if !d.host_key.is_empty() && !d.host_key.starts_with("SHA256:") {
                    return Err("empreinte d'hôte invalide".into());
                }
            } else {
                d.key_path.clear();
                d.host_key.clear();
            }
        }
        "serial" => {
            d.device = d.device.trim().to_string();
            if d.device.is_empty() || d.device.chars().any(|c| c.is_control()) {
                return Err("port série manquant ou invalide".into());
            }
            if !(50..=4_000_000).contains(&d.baud) {
                return Err("débit invalide".into());
            }
            if !matches!(d.data_bits, 7 | 8) {
                return Err("bits de données : 7 ou 8".into());
            }
            if !matches!(d.parity.as_str(), "none" | "even" | "odd") {
                return Err("parité invalide".into());
            }
            if !matches!(d.stop_bits, 1 | 2) {
                return Err("bits de stop : 1 ou 2".into());
            }
            if !matches!(d.flow.as_str(), "xonxoff" | "rtscts" | "none") {
                return Err("contrôle de flux invalide".into());
            }
            if !matches!(d.eol.as_str(), "crlf" | "lf") {
                return Err("fin de ligne invalide".into());
            }
            if d.line_delay_ms > 10_000 {
                return Err("délai entre lignes trop long (10 s au plus)".into());
            }
            if d.leader > 2000 {
                return Err("amorce trop longue (2000 caractères au plus)".into());
            }
        }
        other => return Err(format!("type de destination inconnu : {other}")),
    }
    Ok(d)
}

fn new_id(label: &str, taken: &[Destination]) -> String {
    let base: String = label.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let base = base.trim_matches('-').to_string();
    let base = if base.is_empty() { "dnc".to_string() } else { base };
    let mut id = base.clone();
    let mut k = 2;
    while taken.iter().any(|p| p.id == id) {
        id = format!("{base}-{k}");
        k += 1;
    }
    id
}

/// Adds or replaces (same identifier) a destination; returns the saved one.
fn upsert(list: &mut Vec<Destination>, d: &Destination) -> Result<Destination, String> {
    let mut d = checked(d)?;
    if d.id.trim().is_empty() {
        d.id = new_id(&d.label, list);
    } else {
        d.id = d.id.trim().to_string();
        if !d.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("identifiant invalide".into());
        }
    }
    match list.iter_mut().find(|p| p.id == d.id) {
        Some(slot) => *slot = d.clone(),
        None => list.push(d.clone()),
    }
    Ok(d)
}

/// File name accepted: a bare name, no separator, no `..`, no control character.
fn checked_name(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.trim().is_empty() {
        return Err("nom de fichier vide".into());
    }
    if name == "." || name == ".." || name.contains("..") {
        return Err(format!("nom de fichier refusé : {name}"));
    }
    if name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err(format!("nom de fichier refusé : {name}"));
    }
    if name.len() > 200 {
        return Err("nom de fichier trop long".into());
    }
    Ok(name)
}

/// Writes every file in the folder, all or nothing for existing files: the whole list is checked before any write.
fn send_folder(dest: &Destination, files: &[DncFile]) -> Result<Vec<String>, String> {
    if dest.kind != "folder" {
        return Err("type de destination non géré ici".into());
    }
    if files.is_empty() {
        return Err("aucun fichier à envoyer".into());
    }
    let dir = Path::new(&dest.path);
    if !dir.is_dir() {
        return Err(format!("dossier introuvable : {}", dest.path));
    }
    let mut seen: Vec<&str> = Vec::new();
    for f in files {
        let n = checked_name(&f.name)?;
        if seen.contains(&n) {
            return Err(format!("nom en double : {n}"));
        }
        seen.push(n);
    }
    if !dest.overwrite {
        let present: Vec<&str> = seen.iter().copied().filter(|n| dir.join(n).symlink_metadata().is_ok()).collect();
        if !present.is_empty() {
            return Err(format!("{FILES_EXIST}{}", present.join("\n")));
        }
    }
    let mut written = Vec::new();
    for f in files {
        let target = dir.join(&f.name);
        let tmp = dir.join(format!(".{}.solidus-tmp", f.name));
        let r = std::fs::write(&tmp, f.text.as_bytes()).and_then(|_| std::fs::rename(&tmp, &target));
        if let Err(e) = r {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("écriture de {} impossible : {e}", f.name));
        }
        written.push(target.to_string_lossy().into_owned());
    }
    Ok(written)
}

// ---- Passwords: system keychain, never read back by the page ----

const SERVICE: &str = "solidus-dnc";

/// Secret store (system keychain in production, fake in tests).
trait SecretStore {
    fn set(&self, id: &str, secret: &str) -> Result<(), String>;
    /// `Ok(None)` when no secret is stored.
    fn get(&self, id: &str) -> Result<Option<String>, String>;
    fn delete(&self, id: &str) -> Result<(), String>;
}

struct Keychain;

impl Keychain {
    fn entry(id: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())
    }
}

impl SecretStore for Keychain {
    fn set(&self, id: &str, secret: &str) -> Result<(), String> {
        Self::entry(id)?.set_password(secret).map_err(|e| e.to_string())
    }
    fn get(&self, id: &str) -> Result<Option<String>, String> {
        match Self::entry(id)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        match Self::entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Secrets kept in this process only (keychain unavailable).
static SESSION: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn with_session<R>(f: impl FnOnce(&mut HashMap<String, String>) -> R) -> R {
    let mut g = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

fn checked_id(id: &str) -> Result<(), String> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("identifiant invalide".into());
    }
    Ok(())
}

/// Stores the secret: keychain if possible, else session memory. Returns "keyring" or "session".
fn set_password_in(store: &dyn SecretStore, session: &mut HashMap<String, String>, id: &str, password: &str) -> Result<&'static str, String> {
    checked_id(id)?;
    match store.set(id, password) {
        Ok(()) => {
            session.remove(id);
            Ok("keyring")
        }
        Err(_) => {
            session.insert(id.to_string(), password.to_string());
            Ok("session")
        }
    }
}

fn password_in(store: &dyn SecretStore, session: &HashMap<String, String>, id: &str) -> Option<String> {
    session.get(id).cloned().or_else(|| store.get(id).ok().flatten())
}

fn forget_in(store: &dyn SecretStore, session: &mut HashMap<String, String>, id: &str) {
    session.remove(id);
    let _ = store.delete(id);
}

/// Secret of a destination (session first, then keychain). Internal use (FTP sending), never exposed to the page.
pub(crate) fn password_of(id: &str) -> Option<String> {
    with_session(|s| password_in(&Keychain, s, id))
}

/// Stores the password of a destination; returns where it went ("keyring" or "session"). Never returned afterwards.
#[tauri::command]
pub fn dnc_set_password(id: String, password: String) -> Result<String, String> {
    with_session(|s| set_password_in(&Keychain, s, &id, &password)).map(str::to_string)
}

#[tauri::command]
pub fn dnc_has_password(id: String) -> bool {
    password_of(&id).is_some()
}

#[tauri::command]
pub fn dnc_forget_password(id: String) {
    with_session(|s| forget_in(&Keychain, s, &id));
}

// ---- FTP / FTPS ----

use std::io::Cursor;
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use suppaftp::types::FileType;
use suppaftp::{RustlsConnector, RustlsFtpStream};

/// Connection and read/write timeout (control and data channels).
const FTP_TIMEOUT: Duration = Duration::from_secs(15);
/// Stable prefix of the error returned when a non-anonymous user has no password (the page asks for it).
pub const PASSWORD_REQUIRED: &str = "password-required:";
/// Stable prefix of the error returned when files already exist and overwriting is off:
/// `files-exist:` immediately followed by the file names separated by `\n` (the page translates the message).
pub const FILES_EXIST: &str = "files-exist:";

/// Replaces every occurrence of the password in a message (a server could echo it).
fn scrub(msg: &str, password: Option<&str>) -> String {
    match password {
        Some(p) if !p.is_empty() => msg.replace(p, "***"),
        _ => msg.to_string(),
    }
}

/// User and password to present: empty user = anonymous; otherwise the password is mandatory.
fn credentials(dest: &Destination, password: Option<&str>) -> Result<(String, String), String> {
    if dest.user.trim().is_empty() {
        return Ok(("anonymous".into(), "anonymous@".into()));
    }
    match password {
        Some(p) => Ok((dest.user.clone(), p.to_string())),
        None => Err(format!("{PASSWORD_REQUIRED} mot de passe requis pour {}", dest.user)),
    }
}

/// Last component of a listing entry (some servers return full paths).
fn base_name(entry: &str) -> &str {
    entry.trim_end_matches(['\r', '\n']).rsplit('/').next().unwrap_or("")
}

/// Remote path of a file in the working directory.
fn remote_path(dir: &str, name: &str) -> String {
    if dir == "/" {
        format!("/{name}")
    } else {
        format!("{}/{name}", dir.trim_end_matches('/'))
    }
}

fn tmp_name(name: &str) -> String {
    format!(".{name}.solidus-tmp")
}

/// Trust roots of the operating system.
fn system_roots() -> rustls::RootCertStore {
    let mut roots = rustls::RootCertStore::empty();
    let loaded = rustls_native_certs::load_native_certs();
    roots.add_parsable_certificates(loaded.certs);
    roots
}

fn tls_connector(roots: rustls::RootCertStore) -> Result<RustlsConnector, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(RustlsConnector::from(Arc::new(config)))
}

fn tcp(addr: std::net::SocketAddr) -> std::io::Result<TcpStream> {
    let s = TcpStream::connect_timeout(&addr, FTP_TIMEOUT)?;
    s.set_read_timeout(Some(FTP_TIMEOUT))?;
    s.set_write_timeout(Some(FTP_TIMEOUT))?;
    Ok(s)
}

/// Sends the files by FTP (explicit FTPS when `dest.tls`, never in clear in that case) with the system trust roots.
fn send_ftp(dest: &Destination, password: Option<&str>, files: &[DncFile]) -> Result<Vec<String>, String> {
    send_ftp_with(dest, password, files, system_roots())
}

/// Same with the given trust roots (tests trust their own certificate).
fn send_ftp_with(dest: &Destination, password: Option<&str>, files: &[DncFile], roots: rustls::RootCertStore) -> Result<Vec<String>, String> {
    let r = ftp_session(dest, password, files, roots);
    r.map_err(|e| scrub(&e, password))
}

fn ftp_session(dest: &Destination, password: Option<&str>, files: &[DncFile], roots: rustls::RootCertStore) -> Result<Vec<String>, String> {
    if dest.kind != "ftp" {
        return Err("type de destination non géré ici".into());
    }
    if files.is_empty() {
        return Err("aucun fichier à envoyer".into());
    }
    let mut names: Vec<&str> = Vec::new();
    for f in files {
        let n = checked_name(&f.name)?;
        if names.contains(&n) {
            return Err(format!("nom en double : {n}"));
        }
        names.push(n);
    }
    let (user, pass) = credentials(dest, password)?;
    let connector = if dest.tls { Some(tls_connector(roots)?) } else { None };

    let addrs: Vec<_> = (dest.host.as_str(), dest.port).to_socket_addrs().map_err(|e| format!("hôte introuvable : {} ({e})", dest.host))?.collect();
    let mut last = format!("hôte introuvable : {}", dest.host);
    let mut stream = None;
    for a in addrs {
        match tcp(a) {
            Ok(s) => {
                stream = Some(s);
                break;
            }
            Err(e) => last = format!("connexion à {}:{} impossible : {e}", dest.host, dest.port),
        }
    }
    let stream = stream.ok_or(last)?;
    let mut ftp = RustlsFtpStream::connect_with_stream(stream).map_err(|e| format!("connexion FTP refusée : {e}"))?;
    // Passive data connections get the same delays.
    ftp = ftp.passive_stream_builder(|a| tcp(a).map_err(suppaftp::FtpError::ConnectionError));
    if let Some(c) = connector {
        ftp = ftp.into_secure(c, &dest.host).map_err(|e| format!("TLS refusé ou échoué (aucun repli en clair) : {e}"))?;
    }
    let result = ftp_transfer(&mut ftp, dest, &user, &pass, &names, files);
    let _ = ftp.quit();
    result
}

fn ftp_transfer(ftp: &mut RustlsFtpStream, dest: &Destination, user: &str, pass: &str, names: &[&str], files: &[DncFile]) -> Result<Vec<String>, String> {
    ftp.login(user, pass).map_err(|e| format!("authentification refusée pour {user} : {e}"))?;
    ftp.transfer_type(FileType::Binary).map_err(|e| e.to_string())?;
    if !dest.remote_dir.is_empty() {
        ftp.cwd(&dest.remote_dir).map_err(|e| format!("dossier distant inaccessible : {} ({e})", dest.remote_dir))?;
    }
    let dir = ftp.pwd().unwrap_or_else(|_| dest.remote_dir.clone());

    if !dest.overwrite {
        let listed: Vec<String> = ftp.nlst(None).unwrap_or_default().iter().map(|l| base_name(l).to_string()).collect();
        let mut present: Vec<&str> = Vec::new();
        for n in names {
            if listed.iter().any(|l| l == n) || ftp.size(*n).is_ok() {
                present.push(n);
            }
        }
        if !present.is_empty() {
            return Err(format!("{FILES_EXIST}{}", present.join("\n")));
        }
    }

    // Everything goes under a temporary name first; the renamings come last.
    let mut sent: Vec<String> = Vec::new();
    for f in files {
        let tmp = tmp_name(&f.name);
        let r = ftp.put_file(&tmp, &mut Cursor::new(f.text.as_bytes()));
        sent.push(tmp);
        if let Err(e) = r {
            cleanup(ftp, &sent);
            return Err(format!("envoi de {} impossible : {e}", f.name));
        }
    }
    let mut written = Vec::new();
    for f in files {
        let tmp = tmp_name(&f.name);
        let mut r = ftp.rename(&tmp, &f.name);
        if r.is_err() && dest.overwrite {
            // Some servers refuse to rename onto an existing file.
            let _ = ftp.rm(&f.name);
            r = ftp.rename(&tmp, &f.name);
        }
        if let Err(e) = r {
            cleanup(ftp, &sent);
            return Err(format!("renommage de {} impossible : {e}", f.name));
        }
        written.push(remote_path(&dir, &f.name));
    }
    Ok(written)
}

/// Removes the temporary files left behind (best effort).
fn cleanup(ftp: &mut RustlsFtpStream, tmps: &[String]) {
    for t in tmps {
        let _ = ftp.rm(t);
    }
}

// ---- SFTP ----

use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};

/// Stable prefix of the error returned when the server host key has not been accepted yet: followed by its fingerprint
/// `SHA256:…`; the page shows it and, once the user accepts, saves it in `host_key`.
pub const HOST_KEY: &str = "host-key:";
/// Same when the host key differs from the accepted one (possible interception, or a reinstalled machine).
pub const HOST_KEY_CHANGED: &str = "host-key-changed:";

/// File names checked once: bare names, no duplicate.
fn checked_names(files: &[DncFile]) -> Result<Vec<&str>, String> {
    if files.is_empty() {
        return Err("aucun fichier à envoyer".into());
    }
    let mut names: Vec<&str> = Vec::new();
    for f in files {
        let n = checked_name(&f.name)?;
        if names.contains(&n) {
            return Err(format!("nom en double : {n}"));
        }
        names.push(n);
    }
    Ok(names)
}

enum SshAuth {
    Password(String),
    Key(Arc<PrivateKey>),
}

/// Authentication to present, decided before any network: password (mandatory) or key file (passphrase when encrypted).
fn sftp_auth(dest: &Destination, secret: Option<&str>) -> Result<SshAuth, String> {
    let secret = secret.filter(|s| !s.is_empty());
    if dest.user.trim().is_empty() {
        return Err("utilisateur manquant".into());
    }
    if dest.key_path.trim().is_empty() {
        return match secret {
            Some(p) => Ok(SshAuth::Password(p.to_string())),
            None => Err(format!("{PASSWORD_REQUIRED} mot de passe requis pour {}", dest.user)),
        };
    }
    let path = dest.key_path.trim();
    match russh::keys::load_secret_key(path, secret) {
        Ok(k) => Ok(SshAuth::Key(Arc::new(k))),
        Err(russh::keys::Error::KeyIsEncrypted) if secret.is_none() => Err(format!("{PASSWORD_REQUIRED} phrase de passe requise pour la clé {path}")),
        Err(e) => Err(format!("clé privée illisible ou phrase de passe incorrecte : {path} ({e})")),
    }
}

fn fingerprint(k: &PublicKeyOrCertificate) -> String {
    match k {
        PublicKeyOrCertificate::PublicKey { key, .. } => key.fingerprint(HashAlg::Sha256).to_string(),
        PublicKeyOrCertificate::Certificate(c) => c.public_key().fingerprint(HashAlg::Sha256).to_string(),
    }
}

/// Host key verdict: `None` when the seen key is the accepted one, else the error to return.
fn host_key_error(expected: &str, seen: Option<&str>) -> Option<String> {
    match seen {
        Some(fp) if !expected.is_empty() && fp == expected => None,
        Some(fp) if expected.is_empty() => Some(format!("{HOST_KEY}{fp}")),
        Some(fp) => Some(format!("{HOST_KEY_CHANGED}{fp}")),
        None => None,
    }
}

/// Accepts only the host key whose fingerprint was accepted by the user; records the one seen.
struct HostCheck {
    expected: String,
    seen: Arc<Mutex<Option<String>>>,
}

impl russh::client::Handler for HostCheck {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let fp = fingerprint(key);
        let ok = !self.expected.is_empty() && fp == self.expected;
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = Some(fp);
        Ok(ok)
    }
}

/// Runs a network step with the common delay.
async fn within<T, E: std::fmt::Display>(what: &str, f: impl std::future::Future<Output = Result<T, E>>) -> Result<T, String> {
    match tokio::time::timeout(FTP_TIMEOUT, f).await {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(e)) => Err(format!("{what} : {e}")),
        Err(_) => Err(format!("{what} : délai dépassé ({} s)", FTP_TIMEOUT.as_secs())),
    }
}

/// Sends the files by SFTP. The host key is checked before authentication: an unknown or changed key stops everything
/// before any secret is sent.
async fn send_sftp(dest: &Destination, secret: Option<&str>, files: &[DncFile]) -> Result<Vec<String>, String> {
    sftp_session(dest, secret, files).await.map_err(|e| scrub(&e, secret))
}

async fn sftp_session(dest: &Destination, secret: Option<&str>, files: &[DncFile]) -> Result<Vec<String>, String> {
    if dest.kind != "sftp" {
        return Err("type de destination non géré ici".into());
    }
    let names = checked_names(files)?;
    let auth = sftp_auth(dest, secret)?;
    let expected = dest.host_key.trim().to_string();
    let seen = Arc::new(Mutex::new(None));
    let handler = HostCheck { expected: expected.clone(), seen: seen.clone() };
    let config = Arc::new(russh::client::Config { inactivity_timeout: Some(FTP_TIMEOUT * 4), ..Default::default() });
    let target = format!("connexion SSH à {}:{} impossible", dest.host, dest.port);
    let connected = within(&target, russh::client::connect(config, (dest.host.as_str(), dest.port), handler)).await;
    let seen_fp = seen.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(e) = host_key_error(&expected, seen_fp.as_deref()) {
        return Err(e);
    }
    let mut session = connected?;

    let user = dest.user.trim();
    let denied = format!("authentification refusée pour {user}");
    let result = match &auth {
        SshAuth::Password(p) => within(&denied, session.authenticate_password(user, p.as_str())).await,
        SshAuth::Key(k) => {
            let hash = if k.algorithm().is_rsa() { within(&denied, session.best_supported_rsa_hash()).await?.flatten() } else { None };
            within(&denied, session.authenticate_publickey(user, PrivateKeyWithHashAlg::new(k.clone(), hash))).await
        }
    }?;
    if !result.success() {
        return Err(denied);
    }
    let r = sftp_transfer(&session, dest, &names, files).await;
    let _ = session.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    r
}

async fn sftp_transfer(session: &russh::client::Handle<HostCheck>, dest: &Destination, names: &[&str], files: &[DncFile]) -> Result<Vec<String>, String> {
    use tokio::io::AsyncWriteExt;
    let channel = within("ouverture du canal SSH impossible", session.channel_open_session()).await?;
    within("sous-système SFTP refusé", channel.request_subsystem(true, "sftp")).await?;
    let sftp = within("session SFTP refusée", russh_sftp::client::SftpSession::new(channel.into_stream())).await?;
    sftp.set_timeout(FTP_TIMEOUT.as_secs());

    let wanted = if dest.remote_dir.is_empty() { "." } else { dest.remote_dir.as_str() };
    let unreachable = format!("dossier distant inaccessible : {}", dest.remote_dir);
    let dir = within(&unreachable, sftp.canonicalize(wanted)).await?.to_string();
    if !within(&unreachable, sftp.metadata(dir.as_str())).await?.is_dir() {
        return Err(unreachable);
    }

    if !dest.overwrite {
        let mut present: Vec<&str> = Vec::new();
        for n in names {
            if within("vérification des fichiers distants impossible", sftp.try_exists(remote_path(&dir, n))).await? {
                present.push(n);
            }
        }
        if !present.is_empty() {
            return Err(format!("{FILES_EXIST}{}", present.join("\n")));
        }
    }

    // Everything goes under a temporary name first; the renamings come last.
    let mut sent: Vec<String> = Vec::new();
    for f in files {
        let tmp = remote_path(&dir, &tmp_name(&f.name));
        sent.push(tmp.clone());
        let r = within(&format!("envoi de {} impossible", f.name), async {
            let mut file = sftp.create(tmp.as_str()).await.map_err(|e| e.to_string())?;
            file.write_all(f.text.as_bytes()).await.map_err(|e| e.to_string())?;
            file.close().await.map_err(|e| e.to_string())
        })
        .await;
        if let Err(e) = r {
            sftp_cleanup(&sftp, &sent).await;
            return Err(e);
        }
    }
    let mut written = Vec::new();
    for f in files {
        let tmp = remote_path(&dir, &tmp_name(&f.name));
        let target = remote_path(&dir, &f.name);
        let what = format!("renommage de {} impossible", f.name);
        let r = if dest.overwrite {
            // posix-rename replaces atomically; plain SFTP rename refuses an existing target.
            match within(&what, sftp.posix_rename(tmp.as_str(), target.as_str())).await {
                Ok(true) => Ok(()),
                _ => match within(&what, sftp.rename(tmp.as_str(), target.as_str())).await {
                    Ok(()) => Ok(()),
                    Err(_) => {
                        let _ = within(&what, sftp.remove_file(target.as_str())).await;
                        within(&what, sftp.rename(tmp.as_str(), target.as_str())).await
                    }
                },
            }
        } else {
            within(&what, sftp.rename(tmp.as_str(), target.as_str())).await
        };
        if let Err(e) = r {
            sftp_cleanup(&sftp, &sent).await;
            return Err(e);
        }
        written.push(target);
    }
    let _ = sftp.close().await;
    Ok(written)
}

/// Removes the temporary files left behind (best effort).
async fn sftp_cleanup(sftp: &russh_sftp::client::SftpSession, tmps: &[String]) {
    for t in tmps {
        let _ = tokio::time::timeout(FTP_TIMEOUT, sftp.remove_file(t.as_str())).await;
    }
}

// ---- RS-232 drip feed ----

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// Stable prefix of the error returned when the program is split into several files (a serial link takes one at a time).
pub const ONE_FILE: &str = "one-file:";
/// Stable prefix of the error returned when the user cancelled a serial send.
pub const CANCELLED: &str = "cancelled:";
const XON: u8 = 0x11;
const XOFF: u8 = 0x13;
/// Read / write timeout of the port: the loop checks cancellation and XON/XOFF at least this often.
const SERIAL_TICK: Duration = Duration::from_millis(50);

/// Progress of the serial send in progress (one at a time), read by the page every few hundred ms.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct SerialProgress {
    pub active: bool,
    /// Bytes handed to the port, out of `total`.
    pub sent: u64,
    pub total: u64,
    /// Stopped by the machine (XOFF received, or CTS low).
    pub paused: bool,
}

pub(crate) struct SerialState {
    active: AtomicBool,
    cancel: AtomicBool,
    paused: AtomicBool,
    sent: AtomicU64,
    total: AtomicU64,
}

impl SerialState {
    const fn new() -> Self {
        SerialState { active: AtomicBool::new(false), cancel: AtomicBool::new(false), paused: AtomicBool::new(false), sent: AtomicU64::new(0), total: AtomicU64::new(0) }
    }
    fn progress(&self) -> SerialProgress {
        SerialProgress {
            active: self.active.load(Ordering::SeqCst),
            sent: self.sent.load(Ordering::SeqCst),
            total: self.total.load(Ordering::SeqCst),
            paused: self.paused.load(Ordering::SeqCst),
        }
    }
    fn cancelled(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(format!("{CANCELLED} envoi annulé"));
        }
        Ok(())
    }
}

static SERIAL: SerialState = SerialState::new();

/// Bytes to send, line by line: optional NUL leader, `%` start and end lines (added when absent), chosen end of line.
fn serial_chunks(text: &str, d: &Destination) -> Result<Vec<Vec<u8>>, String> {
    let eol: &[u8] = if d.eol == "lf" { b"\n" } else { b"\r\n" };
    let mut lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        return Err("programme vide".into());
    }
    if d.flow == "xonxoff" && text.bytes().any(|b| b == XON || b == XOFF) {
        return Err("le programme contient un caractère XON ou XOFF, incompatible avec le contrôle de flux logiciel".into());
    }
    if d.percent {
        while lines.first().is_some_and(|l| l.trim().is_empty()) {
            lines.remove(0);
        }
        if lines.first().map(|l| l.trim()) != Some("%") {
            lines.insert(0, "%");
        }
        if lines.len() < 2 || lines.last().map(|l| l.trim()) != Some("%") {
            lines.push("%");
        }
    }
    let mut out = Vec::with_capacity(lines.len() + 1);
    if d.leader > 0 {
        out.push(vec![0u8; d.leader as usize]);
    }
    for l in lines {
        let mut v = l.as_bytes().to_vec();
        v.extend_from_slice(eol);
        out.push(v);
    }
    Ok(out)
}

fn transient(e: &std::io::Error) -> bool {
    matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted)
}

/// Software flow control: reads what the machine sent (XOFF stops, XON resumes); while stopped, waits here.
fn poll_flow(port: &mut dyn serialport::SerialPort, st: &SerialState) -> Result<(), String> {
    let mut buf = [0u8; 64];
    loop {
        st.cancelled()?;
        let paused = st.paused.load(Ordering::SeqCst);
        let waiting = port.bytes_to_read().map_err(|e| e.to_string())?;
        if waiting == 0 && !paused {
            return Ok(());
        }
        match port.read(&mut buf) {
            Ok(n) => {
                for &b in &buf[..n] {
                    match b {
                        XOFF => st.paused.store(true, Ordering::SeqCst),
                        XON => st.paused.store(false, Ordering::SeqCst),
                        _ => {}
                    }
                }
            }
            Err(e) if transient(&e) => {}
            Err(e) => return Err(format!("lecture du port impossible : {e}")),
        }
    }
}

/// Waits until the port has sent everything handed to it (so that an XOFF stops the machine within a few characters).
fn wait_drained(port: &mut dyn serialport::SerialPort, st: &SerialState) -> Result<(), String> {
    while port.bytes_to_write().unwrap_or(0) > 0 {
        st.cancelled()?;
        std::thread::sleep(Duration::from_millis(2));
    }
    Ok(())
}

/// Sends the lines one after the other. XON/XOFF: at most 16 bytes per write, drained before the next one.
fn drip(port: &mut dyn serialport::SerialPort, chunks: &[Vec<u8>], d: &Destination, st: &SerialState) -> Result<(), String> {
    let soft = d.flow == "xonxoff";
    let step = if soft { 16 } else { 256 };
    let delay = Duration::from_millis(d.line_delay_ms as u64);
    for (i, chunk) in chunks.iter().enumerate() {
        let mut off = 0;
        while off < chunk.len() {
            st.cancelled()?;
            if soft {
                poll_flow(port, st)?;
            }
            let end = (off + step).min(chunk.len());
            match port.write(&chunk[off..end]) {
                Ok(n) => {
                    off += n;
                    st.sent.fetch_add(n as u64, Ordering::SeqCst);
                    if !soft {
                        st.paused.store(false, Ordering::SeqCst);
                    }
                }
                // Hardware flow control: CTS low, the port does not take more.
                Err(e) if transient(&e) => {
                    if !soft {
                        st.paused.store(true, Ordering::SeqCst);
                    }
                }
                Err(e) => return Err(format!("écriture sur {} impossible : {e}", d.device)),
            }
            if soft {
                wait_drained(port, st)?;
            }
        }
        if !delay.is_zero() && i + 1 < chunks.len() {
            let until = std::time::Instant::now() + delay;
            while std::time::Instant::now() < until {
                st.cancelled()?;
                std::thread::sleep((until - std::time::Instant::now()).min(Duration::from_millis(10)));
            }
        }
    }
    wait_drained(port, st)
}

fn open_port(d: &Destination) -> Result<Box<dyn serialport::SerialPort>, String> {
    use serialport::{DataBits, FlowControl, Parity, StopBits};
    serialport::new(d.device.as_str(), d.baud)
        .data_bits(if d.data_bits == 7 { DataBits::Seven } else { DataBits::Eight })
        .parity(match d.parity.as_str() {
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            _ => Parity::None,
        })
        .stop_bits(if d.stop_bits == 2 { StopBits::Two } else { StopBits::One })
        // XON/XOFF is handled in `drip`, not by the driver: the characters reach this code (pause shown, cancel possible).
        .flow_control(if d.flow == "rtscts" { FlowControl::Hardware } else { FlowControl::None })
        .timeout(SERIAL_TICK)
        .open()
        .map_err(|e| format!("ouverture du port {} impossible : {e}", d.device))
}

/// Drip-feeds one program on the serial port; returns the port and the file name. Refuses split programs.
fn send_serial(dest: &Destination, files: &[DncFile], st: &SerialState) -> Result<Vec<String>, String> {
    if dest.kind != "serial" {
        return Err("type de destination non géré ici".into());
    }
    if files.is_empty() {
        return Err("aucun fichier à envoyer".into());
    }
    if files.len() > 1 {
        return Err(format!("{ONE_FILE} une liaison série n'envoie qu'un programme à la fois ({} fichiers)", files.len()));
    }
    let chunks = serial_chunks(&files[0].text, dest)?;
    if st.active.swap(true, Ordering::SeqCst) {
        return Err("un envoi série est déjà en cours".into());
    }
    st.cancel.store(false, Ordering::SeqCst);
    st.paused.store(false, Ordering::SeqCst);
    st.sent.store(0, Ordering::SeqCst);
    st.total.store(chunks.iter().map(|c| c.len() as u64).sum(), Ordering::SeqCst);
    let r = open_port(dest).and_then(|mut port| {
        let _ = port.clear(serialport::ClearBuffer::Input);
        let r = drip(port.as_mut(), &chunks, dest, st);
        if r.is_err() {
            let _ = port.clear(serialport::ClearBuffer::Output);
        }
        r
    });
    st.paused.store(false, Ordering::SeqCst);
    st.active.store(false, Ordering::SeqCst);
    r.map(|_| vec![format!("{} : {}", dest.device, files[0].name)])
}

/// Serial ports of the system (names to show; any other name can be typed).
#[tauri::command]
pub fn dnc_serial_ports() -> Vec<String> {
    serialport::available_ports().map(|l| l.into_iter().map(|p| p.port_name).collect()).unwrap_or_default()
}

/// Progress of the serial send (inactive when none runs).
#[tauri::command]
pub fn dnc_progress() -> SerialProgress {
    SERIAL.progress()
}

/// Stops the serial send in progress (the error of `dnc_send` then starts with `cancelled:`).
#[tauri::command]
pub fn dnc_cancel() {
    if SERIAL.active.load(Ordering::SeqCst) {
        SERIAL.cancel.store(true, Ordering::SeqCst);
    }
}

/// Registered destinations.
#[tauri::command]
pub fn dnc_destinations(app: AppHandle) -> Vec<Destination> {
    load(&app)
}

/// Adds or replaces a destination (identifier generated when absent).
#[tauri::command]
pub fn dnc_save(app: AppHandle, destination: Destination) -> Result<Destination, String> {
    let mut list = load(&app);
    let d = upsert(&mut list, &destination)?;
    save(&app, &list)?;
    Ok(d)
}

#[tauri::command]
pub fn dnc_remove(app: AppHandle, id: String) -> Result<(), String> {
    let mut list = load(&app);
    list.retain(|d| d.id != id);
    save(&app, &list)?;
    dnc_forget_password(id);
    Ok(())
}

/// Sends the files to a registered destination; returns the paths written. `password`: one-off entry (never kept),
/// otherwise the stored one; a missing password for a named FTP user gives an error starting with `password-required:`.
/// SFTP: the stored secret is the password, or the passphrase of the key file; an unknown host key gives `host-key:SHA256:…`,
/// a host key different from the accepted one `host-key-changed:SHA256:…` (nothing is sent, no secret goes out).
/// Serial: one file only (`one-file:` otherwise); progress through `dnc_progress`, `dnc_cancel` stops it (`cancelled:`).
#[tauri::command]
pub async fn dnc_send(app: AppHandle, id: String, files: Vec<DncFile>, password: Option<String>) -> Result<Vec<String>, String> {
    let dest = load(&app).into_iter().find(|d| d.id == id).ok_or("destination inconnue")?;
    match dest.kind.as_str() {
        "folder" => tauri::async_runtime::spawn_blocking(move || send_folder(&dest, &files)).await.map_err(|e| e.to_string())?,
        "ftp" => {
            let pw = password.or_else(|| password_of(&id));
            tauri::async_runtime::spawn_blocking(move || send_ftp(&dest, pw.as_deref(), &files)).await.map_err(|e| e.to_string())?
        }
        "sftp" => {
            let pw = password.or_else(|| password_of(&id));
            send_sftp(&dest, pw.as_deref(), &files).await
        }
        "serial" => tauri::async_runtime::spawn_blocking(move || send_serial(&dest, &files, &SERIAL)).await.map_err(|e| e.to_string())?,
        _ => Err("type de destination inconnu".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("solidus-dnc-{tag}-{}-{:?}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn folder(dir: &Path, overwrite: bool) -> Destination {
        Destination { label: "Atelier".into(), kind: "folder".into(), path: dir.to_string_lossy().into_owned(), overwrite, ..Default::default() }
    }

    fn file(n: &str, t: &str) -> DncFile {
        DncFile { name: n.into(), text: t.into() }
    }

    fn ftp() -> Destination {
        Destination { label: "Machine".into(), kind: "ftp".into(), host: "10.0.0.5".into(), port: 21, ..Default::default() }
    }

    #[test]
    fn validates_folder_destinations() {
        let dir = tmp_dir("v");
        assert!(checked(&folder(&dir, false)).is_ok());
        let mut d = folder(&dir, false);
        d.label = "  ".into();
        assert!(checked(&d).is_err());
        d = folder(&dir, false);
        d.path = "relatif/dossier".into();
        assert!(checked(&d).unwrap_err().contains("absolu"));
        d.path = dir.join("absent").to_string_lossy().into_owned();
        assert!(checked(&d).unwrap_err().contains("introuvable"));
        d.kind = "scp".into();
        assert!(checked(&d).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn validates_ftp_destinations() {
        assert!(checked(&ftp()).is_ok());
        let mut d = ftp();
        d.host = "".into();
        assert!(checked(&d).is_err());
        d.host = "a b".into();
        assert!(checked(&d).is_err());
        d = ftp();
        d.port = 0;
        assert!(checked(&d).is_err());
        d.port = 65535;
        assert!(checked(&d).is_ok());
    }

    #[test]
    fn upsert_generates_and_replaces() {
        let mut list = Vec::new();
        let a = upsert(&mut list, &ftp()).unwrap();
        assert_eq!(a.id, "machine");
        let b = upsert(&mut list, &ftp()).unwrap();
        assert_eq!(b.id, "machine-2");
        let mut c = a.clone();
        c.host = "10.0.0.9".into();
        upsert(&mut list, &c).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].host, "10.0.0.9");
        let mut bad = a.clone();
        bad.id = "../x".into();
        assert!(upsert(&mut list, &bad).is_err());
    }

    #[test]
    fn file_names() {
        for ok in ["part.nc", "O0001", "pièce 1.gcode", ".hidden"] {
            assert!(checked_name(ok).is_ok(), "{ok}");
        }
        for bad in ["", "  ", "..", "a/b.nc", "a\\b.nc", "../x", "a..b", "x\n.nc", "a\0b", "c:x"] {
            assert!(checked_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn sends_to_folder_without_leftover() {
        let dir = tmp_dir("s");
        let w = send_folder(&folder(&dir, false), &[file("a.nc", "G0 X0\n"), file("b.nc", "M30\n")]).unwrap();
        assert_eq!(w.len(), 2);
        assert_eq!(std::fs::read_to_string(dir.join("a.nc")).unwrap(), "G0 X0\n");
        assert_eq!(std::fs::read_to_string(dir.join("b.nc")).unwrap(), "M30\n");
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| !n.contains("solidus-tmp")), "{names:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_overwrite_all_or_nothing() {
        let dir = tmp_dir("o");
        std::fs::write(dir.join("b.nc"), "old").unwrap();
        let e = send_folder(&folder(&dir, false), &[file("a.nc", "new"), file("b.nc", "new")]).unwrap_err();
        assert_eq!(e, format!("{FILES_EXIST}b.nc"), "{e}");
        assert!(!dir.join("a.nc").exists());
        assert_eq!(std::fs::read_to_string(dir.join("b.nc")).unwrap(), "old");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn overwrites_when_allowed() {
        let dir = tmp_dir("w");
        std::fs::write(dir.join("b.nc"), "old").unwrap();
        send_folder(&folder(&dir, true), &[file("b.nc", "new")]).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("b.nc")).unwrap(), "new");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_bad_lists_before_writing() {
        let dir = tmp_dir("b");
        let d = folder(&dir, true);
        assert!(send_folder(&d, &[]).is_err());
        assert!(send_folder(&d, &[file("a.nc", "x"), file("../evil", "x")]).is_err());
        assert!(send_folder(&d, &[file("a.nc", "x"), file("a.nc", "y")]).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn serialization_has_no_secret_field() {
        let mut d = ftp();
        d.user = "op".into();
        let v = serde_json::to_value(&d).unwrap();
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        for k in keys {
            let k = k.to_ascii_lowercase();
            assert!(!k.contains("pass") && !k.contains("secret") && !k.contains("token") && !k.contains("pwd"), "{k}");
        }
        // A password sent by the page is ignored, not kept.
        let back: Destination = serde_json::from_str(r#"{"label":"x","kind":"ftp","host":"h","port":21,"password":"p"}"#).unwrap();
        assert!(!serde_json::to_string(&back).unwrap().contains("\"p\""));
    }

    use std::cell::RefCell;

    #[derive(Default)]
    struct Fake {
        map: RefCell<HashMap<String, String>>,
        broken: bool,
    }

    impl SecretStore for Fake {
        fn set(&self, id: &str, secret: &str) -> Result<(), String> {
            if self.broken {
                return Err("no keychain".into());
            }
            self.map.borrow_mut().insert(id.into(), secret.into());
            Ok(())
        }
        fn get(&self, id: &str) -> Result<Option<String>, String> {
            if self.broken {
                return Err("no keychain".into());
            }
            Ok(self.map.borrow().get(id).cloned())
        }
        fn delete(&self, id: &str) -> Result<(), String> {
            if self.broken {
                return Err("no keychain".into());
            }
            self.map.borrow_mut().remove(id);
            Ok(())
        }
    }

    #[test]
    fn password_goes_to_keychain() {
        let st = Fake::default();
        let mut ses = HashMap::new();
        assert_eq!(set_password_in(&st, &mut ses, "machine", "s3cret").unwrap(), "keyring");
        assert!(ses.is_empty());
        assert_eq!(password_in(&st, &ses, "machine").as_deref(), Some("s3cret"));
        assert_eq!(password_in(&st, &ses, "autre"), None);
        forget_in(&st, &mut ses, "machine");
        assert_eq!(password_in(&st, &ses, "machine"), None);
    }

    #[test]
    fn password_falls_back_to_session() {
        let st = Fake { broken: true, ..Default::default() };
        let mut ses = HashMap::new();
        assert_eq!(set_password_in(&st, &mut ses, "machine", "s3cret").unwrap(), "session");
        assert_eq!(password_in(&st, &ses, "machine").as_deref(), Some("s3cret"));
        forget_in(&st, &mut ses, "machine");
        assert_eq!(password_in(&st, &ses, "machine"), None);
    }

    #[test]
    fn session_secret_is_dropped_once_keychain_works() {
        let mut ses = HashMap::new();
        set_password_in(&Fake { broken: true, ..Default::default() }, &mut ses, "m", "old").unwrap();
        let st = Fake::default();
        set_password_in(&st, &mut ses, "m", "new").unwrap();
        assert!(ses.is_empty());
        assert_eq!(password_in(&st, &ses, "m").as_deref(), Some("new"));
    }

    #[test]
    fn password_refuses_bad_id() {
        let st = Fake::default();
        let mut ses = HashMap::new();
        assert!(set_password_in(&st, &mut ses, "", "x").is_err());
        assert!(set_password_in(&st, &mut ses, "../x", "x").is_err());
    }

    #[test]
    fn dnc_json_never_holds_the_password() {
        let st = Fake::default();
        let mut ses = HashMap::new();
        let mut list = Vec::new();
        let d = upsert(&mut list, &ftp()).unwrap();
        set_password_in(&st, &mut ses, &d.id, "TopSecret-42").unwrap();
        let json = String::from_utf8(serde_json::to_vec_pretty(&list).unwrap()).unwrap();
        assert!(!json.contains("TopSecret-42"));
    }

    #[test]
    fn real_keychain_never_panics() {
        // Headless CI has no keychain: any outcome is fine, but nothing may panic and a stored secret must read back.
        let id = format!("test-{}", std::process::id());
        let r = with_session(|s| set_password_in(&Keychain, s, &id, "pw")).unwrap();
        assert!(r == "keyring" || r == "session");
        assert_eq!(password_of(&id).as_deref(), Some("pw"));
        assert!(dnc_has_password(id.clone()));
        dnc_forget_password(id.clone());
        assert!(!dnc_has_password(id));
    }

    // ---- FTP: pure parts ----

    fn ftp_user(user: &str) -> Destination {
        Destination { user: user.into(), ..ftp() }
    }

    #[test]
    fn ftp_credentials() {
        assert_eq!(credentials(&ftp_user(""), None).unwrap().0, "anonymous");
        assert_eq!(credentials(&ftp_user("  "), Some("x")).unwrap().0, "anonymous");
        assert_eq!(credentials(&ftp_user("op"), Some("pw")).unwrap(), ("op".into(), "pw".into()));
        let e = credentials(&ftp_user("op"), None).unwrap_err();
        assert!(e.starts_with(PASSWORD_REQUIRED), "{e}");
    }

    #[test]
    fn ftp_password_required_before_any_network() {
        // Unreachable address: the error must come from the missing password, not from a connection attempt.
        let e = send_ftp(&ftp_user("op"), None, &[file("a.nc", "x")]).unwrap_err();
        assert!(e.starts_with(PASSWORD_REQUIRED), "{e}");
    }

    #[test]
    fn ftp_refuses_bad_lists_without_network() {
        let d = ftp_user("");
        assert!(send_ftp(&d, None, &[]).is_err());
        assert!(send_ftp(&d, None, &[file("../x", "x")]).is_err());
        assert!(send_ftp(&d, None, &[file("a", "x"), file("a", "y")]).unwrap_err().contains("double"));
        assert!(send_ftp(&folder(Path::new("/"), false), None, &[file("a", "x")]).is_err());
    }

    #[test]
    fn ftp_scrub_hides_password() {
        assert_eq!(scrub("530 bad password hunter2 for op", Some("hunter2")), "530 bad password *** for op");
        assert_eq!(scrub("abc", Some("")), "abc");
        assert_eq!(scrub("abc", None), "abc");
    }

    #[test]
    fn ftp_listing_names_and_paths() {
        assert_eq!(base_name("/pub/a.nc\r\n"), "a.nc");
        assert_eq!(base_name("a.nc"), "a.nc");
        assert_eq!(remote_path("/", "a.nc"), "/a.nc");
        assert_eq!(remote_path("/prog/", "a.nc"), "/prog/a.nc");
        assert_eq!(tmp_name("a.nc"), ".a.nc.solidus-tmp");
    }

    // ---- FTP: integration against pyftpdlib (ignored by default) ----
    //
    // Needs python3 with pyftpdlib + pyopenssl (container: apt-get install python3-pyftpdlib python3-openssl). Run:
    //   cd apps/desktop/src-tauri && cargo test dnc::tests::ftp_it -- --ignored --test-threads=1
    // Each test starts tests/ftp_server.py on a free local port (FTP in clear, or FTPS with a certificate generated at launch).

    struct Server {
        child: std::process::Child,
        port: u16,
        root: PathBuf,
        cert: PathBuf,
    }

    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_dir_all(self.cert.parent().unwrap());
        }
    }

    fn server(mode: &str) -> Server {
        use std::io::{BufRead, BufReader};
        let root = tmp_dir("ftp");
        let cert = root.join("cert.der");
        let srv = root.join("srv");
        std::fs::create_dir_all(&srv).unwrap();
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ftp_server.py");
        let mut child = std::process::Command::new("python3")
            .args([script, mode, srv.to_str().unwrap(), cert.to_str().unwrap()])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("python3");
        let mut line = String::new();
        BufReader::new(child.stdout.as_mut().unwrap()).read_line(&mut line).unwrap();
        let port = line.trim().strip_prefix("PORT ").unwrap_or_else(|| panic!("server did not start: {line:?}")).parse().unwrap();
        Server { child, port, root: srv, cert }
    }

    fn roots_of(s: &Server) -> rustls::RootCertStore {
        let mut r = rustls::RootCertStore::empty();
        if let Ok(der) = std::fs::read(&s.cert) {
            r.add(rustls::pki_types::CertificateDer::from(der)).unwrap();
        }
        r
    }

    fn dest_of(s: &Server, tls: bool, overwrite: bool) -> Destination {
        Destination { label: "T".into(), kind: "ftp".into(), host: "127.0.0.1".into(), port: s.port, user: "op".into(), tls, overwrite, ..Default::default() }
    }

    #[test]
    #[ignore]
    fn ftp_it_sends_in_clear() {
        let s = server("plain");
        let w = send_ftp_with(&dest_of(&s, false, false), Some("secret"), &[file("a.nc", "G0 X0\n"), file("b.nc", "M30\n")], roots_of(&s)).unwrap();
        assert_eq!(w, vec!["/a.nc".to_string(), "/b.nc".to_string()]);
        assert_eq!(std::fs::read_to_string(s.root.join("a.nc")).unwrap(), "G0 X0\n");
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "M30\n");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 2, "no temporary file left");
    }

    #[test]
    #[ignore]
    fn ftp_it_sends_over_tls() {
        let s = server("tls");
        let w = send_ftp_with(&dest_of(&s, true, false), Some("secret"), &[file("a.nc", "G0 X0\n")], roots_of(&s)).unwrap();
        assert_eq!(w, vec!["/a.nc".to_string()]);
        assert_eq!(std::fs::read_to_string(s.root.join("a.nc")).unwrap(), "G0 X0\n");
    }

    #[test]
    #[ignore]
    fn ftp_it_untrusted_certificate_is_refused() {
        let s = server("tls");
        let e = send_ftp_with(&dest_of(&s, true, false), Some("secret"), &[file("a.nc", "x")], rustls::RootCertStore::empty()).unwrap_err();
        assert!(!e.contains("secret"), "{e}");
        assert!(!s.root.join("a.nc").exists());
    }

    #[test]
    #[ignore]
    fn ftp_it_refuses_overwrite_all_or_nothing() {
        let s = server("plain");
        std::fs::write(s.root.join("b.nc"), "old").unwrap();
        let e = send_ftp_with(&dest_of(&s, false, false), Some("secret"), &[file("a.nc", "new"), file("b.nc", "new")], roots_of(&s)).unwrap_err();
        assert_eq!(e, format!("{FILES_EXIST}b.nc"), "{e}");
        assert!(!s.root.join("a.nc").exists());
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "old");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 1);
    }

    #[test]
    #[ignore]
    fn ftp_it_overwrites_when_allowed() {
        let s = server("plain");
        std::fs::write(s.root.join("b.nc"), "old").unwrap();
        send_ftp_with(&dest_of(&s, false, true), Some("secret"), &[file("b.nc", "new")], roots_of(&s)).unwrap();
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "new");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 1);
    }

    #[test]
    #[ignore]
    fn ftp_it_remote_dir() {
        let s = server("plain");
        std::fs::create_dir(s.root.join("prog")).unwrap();
        let mut d = dest_of(&s, false, false);
        d.remote_dir = "prog".into();
        let w = send_ftp_with(&d, Some("secret"), &[file("a.nc", "x")], roots_of(&s)).unwrap();
        assert_eq!(w, vec!["/prog/a.nc".to_string()]);
        assert!(s.root.join("prog/a.nc").exists());
        d.remote_dir = "absent".into();
        assert!(send_ftp_with(&d, Some("secret"), &[file("a.nc", "x")], roots_of(&s)).unwrap_err().contains("absent"));
    }

    #[test]
    #[ignore]
    fn ftp_it_wrong_password_never_leaks() {
        let s = server("plain");
        let e = send_ftp_with(&dest_of(&s, false, false), Some("Wr0ng-pw-42"), &[file("a.nc", "x")], roots_of(&s)).unwrap_err();
        assert!(e.contains("authentification"), "{e}");
        assert!(!e.contains("Wr0ng-pw-42"), "{e}");
        assert!(!s.root.join("a.nc").exists());
    }

    #[test]
    #[ignore]
    fn ftp_it_anonymous_is_read_only_here() {
        let s = server("plain");
        let mut d = dest_of(&s, false, false);
        d.user = "".into();
        // The anonymous account of the test server has no write right: login works, sending is refused.
        assert!(send_ftp_with(&d, None, &[file("a.nc", "x")], roots_of(&s)).is_err());
        assert!(!s.root.join("a.nc").exists());
    }

    #[test]
    #[ignore]
    fn ftp_it_tls_refused_by_plain_server_is_an_error() {
        let s = server("plain");
        let e = send_ftp_with(&dest_of(&s, true, false), Some("secret"), &[file("a.nc", "x")], roots_of(&s)).unwrap_err();
        assert!(e.contains("TLS") && !e.contains("secret"), "{e}");
        assert!(!s.root.join("a.nc").exists());
    }

    // ---- SFTP: pure parts ----

    const ENCRYPTED_KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABA0rwSpNW
sUkza4vDSneephAAAAEAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIEOfS5kOt/2gfGRD
8lxTBbbbM8aA4Xtn/gC1csyPG+P+AAAAkIw8T2Bl7YrGbxrFzZqGbjfo990gbhaNxc4OXs
EQLK4ST006wuIkkhu5SKCBmIhtingss2d6ZREMDXMoVmz69i/gvheigC5hC3tIwLtWRZqS
ceAIiWsmOjcgOmN9mSueJ42Q3bp+gKw8fvlPf6TEXSutCwG11TqMB2OCn7dZPZuLmBqK67
cqUYKo83Ox0u28GQ==
-----END OPENSSH PRIVATE KEY-----
";

    fn sftp_dest() -> Destination {
        Destination { label: "Tour".into(), kind: "sftp".into(), host: "10.0.0.7".into(), port: 22, user: "cnc".into(), ..Default::default() }
    }

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    #[test]
    fn validates_sftp_destinations() {
        assert!(checked(&sftp_dest()).is_ok());
        let mut d = sftp_dest();
        d.user = " ".into();
        assert!(checked(&d).unwrap_err().contains("utilisateur"));
        d = sftp_dest();
        d.key_path = "relative/id_ed25519".into();
        assert!(checked(&d).unwrap_err().contains("absolu"));
        let dir = tmp_dir("k");
        d.key_path = dir.join("absent").to_string_lossy().into_owned();
        assert!(checked(&d).unwrap_err().contains("introuvable"));
        std::fs::write(dir.join("id"), ENCRYPTED_KEY).unwrap();
        d.key_path = dir.join("id").to_string_lossy().into_owned();
        assert!(checked(&d).is_ok());
        d.host_key = "MD5:aa".into();
        assert!(checked(&d).is_err());
        d.host_key = " SHA256:abc ".into();
        assert_eq!(checked(&d).unwrap().host_key, "SHA256:abc");
        // FTP destinations never keep SSH fields.
        let f = checked(&Destination { key_path: "/x".into(), host_key: "SHA256:x".into(), ..ftp() }).unwrap();
        assert!(f.key_path.is_empty() && f.host_key.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sftp_secret_required_before_any_network() {
        // Unreachable address: the error must come from the missing secret, not from a connection attempt.
        let e = run(send_sftp(&sftp_dest(), None, &[file("a.nc", "x")])).unwrap_err();
        assert!(e.starts_with(PASSWORD_REQUIRED), "{e}");
        let e = run(send_sftp(&sftp_dest(), Some(""), &[file("a.nc", "x")])).unwrap_err();
        assert!(e.starts_with(PASSWORD_REQUIRED), "{e}");
        let dir = tmp_dir("kp");
        std::fs::write(dir.join("id"), ENCRYPTED_KEY).unwrap();
        let d = Destination { key_path: dir.join("id").to_string_lossy().into_owned(), ..sftp_dest() };
        let e = run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap_err();
        assert!(e.starts_with(PASSWORD_REQUIRED) && e.contains("phrase"), "{e}");
        let e = run(send_sftp(&d, Some("wrong-pp"), &[file("a.nc", "x")])).unwrap_err();
        assert!(e.contains("illisible") && !e.contains("wrong-pp"), "{e}");
        assert!(matches!(sftp_auth(&d, Some("pp")), Ok(SshAuth::Key(_))));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sftp_refuses_bad_lists_without_network() {
        let d = sftp_dest();
        assert!(run(send_sftp(&d, Some("pw"), &[])).is_err());
        assert!(run(send_sftp(&d, Some("pw"), &[file("../x", "x")])).is_err());
        assert!(run(send_sftp(&d, Some("pw"), &[file("a", "x"), file("a", "y")])).unwrap_err().contains("double"));
        assert!(run(send_sftp(&ftp(), Some("pw"), &[file("a", "x")])).is_err());
    }

    #[test]
    fn sftp_host_key_verdicts() {
        assert_eq!(host_key_error("", Some("SHA256:abc")).unwrap(), "host-key:SHA256:abc");
        assert_eq!(host_key_error("SHA256:old", Some("SHA256:new")).unwrap(), "host-key-changed:SHA256:new");
        assert_eq!(host_key_error("SHA256:abc", Some("SHA256:abc")), None);
        assert_eq!(host_key_error("SHA256:abc", None), None);
    }

    // ---- SFTP: integration against OpenSSH sshd (ignored by default) ----
    //
    // Needs /usr/sbin/sshd and ssh-keygen (container: apt-get install openssh-server). Run:
    //   cd apps/desktop/src-tauri && cargo test dnc::tests::sftp_it -- --ignored --test-threads=1
    // Each test starts sshd on a free local port for the current user (keys and authorized_keys in a temporary folder).

    struct Sshd {
        child: std::process::Child,
        port: u16,
        base: PathBuf,
        /// Upload folder (absolute, used as remote_dir).
        root: PathBuf,
        user: String,
        fingerprint: String,
    }

    impl Drop for Sshd {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    fn keygen(path: &Path, kind: &str, passphrase: &str) {
        let st = std::process::Command::new("ssh-keygen").args(["-q", "-t", kind, "-N", passphrase, "-C", "t", "-f"]).arg(path).status().expect("ssh-keygen");
        assert!(st.success());
    }

    fn sshd() -> Sshd {
        let base = tmp_dir("sshd");
        let root = base.join("srv");
        std::fs::create_dir_all(&root).unwrap();
        keygen(&base.join("host"), "ed25519", "");
        keygen(&base.join("plain"), "ed25519", "");
        keygen(&base.join("rsa"), "rsa", "pp");
        let mut auth = std::fs::read_to_string(base.join("plain.pub")).unwrap();
        auth += &std::fs::read_to_string(base.join("rsa.pub")).unwrap();
        std::fs::write(base.join("authorized_keys"), auth).unwrap();
        let out = std::process::Command::new("ssh-keygen").args(["-l", "-E", "sha256", "-f"]).arg(base.join("host.pub")).output().unwrap();
        let fingerprint = String::from_utf8_lossy(&out.stdout).split_whitespace().nth(1).unwrap().to_string();
        let user = String::from_utf8(std::process::Command::new("id").arg("-un").output().unwrap().stdout).unwrap().trim().to_string();
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let _ = std::fs::create_dir_all("/run/sshd");
        let cfg = format!(
            "Port {port}\nListenAddress 127.0.0.1\nHostKey {b}/host\nPidFile none\nUsePAM no\nStrictModes no\nAuthorizedKeysFile {b}/authorized_keys\nPasswordAuthentication yes\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nPermitRootLogin yes\nSubsystem sftp internal-sftp\nLogLevel QUIET\n",
            b = base.display()
        );
        std::fs::write(base.join("sshd_config"), cfg).unwrap();
        let child = std::process::Command::new("/usr/sbin/sshd").args(["-D", "-e", "-f"]).arg(base.join("sshd_config")).spawn().expect("sshd");
        for _ in 0..100 {
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Sshd { child, port, base, root, user, fingerprint }
    }

    fn sdest(s: &Sshd, overwrite: bool) -> Destination {
        Destination {
            label: "T".into(),
            kind: "sftp".into(),
            host: "127.0.0.1".into(),
            port: s.port,
            user: s.user.clone(),
            remote_dir: s.root.to_string_lossy().into_owned(),
            key_path: s.base.join("plain").to_string_lossy().into_owned(),
            host_key: s.fingerprint.clone(),
            overwrite,
            ..Default::default()
        }
    }

    #[test]
    #[ignore]
    fn sftp_it_unknown_host_key_is_refused_with_its_fingerprint() {
        let s = sshd();
        let d = Destination { host_key: String::new(), ..sdest(&s, false) };
        let e = run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap_err();
        assert_eq!(e, format!("{HOST_KEY}{}", s.fingerprint));
        let d = Destination { host_key: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".into(), ..sdest(&s, false) };
        let e = run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap_err();
        assert_eq!(e, format!("{HOST_KEY_CHANGED}{}", s.fingerprint));
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 0);
    }

    #[test]
    #[ignore]
    fn sftp_it_sends_with_a_key() {
        let s = sshd();
        let w = run(send_sftp(&sdest(&s, false), None, &[file("a.nc", "G0 X0\n"), file("b.nc", "M30\n")])).unwrap();
        let root = s.root.to_string_lossy().into_owned();
        assert_eq!(w, vec![format!("{root}/a.nc"), format!("{root}/b.nc")]);
        assert_eq!(std::fs::read_to_string(s.root.join("a.nc")).unwrap(), "G0 X0\n");
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "M30\n");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 2, "no temporary file left");
    }

    #[test]
    #[ignore]
    fn sftp_it_encrypted_rsa_key() {
        let s = sshd();
        let d = Destination { key_path: s.base.join("rsa").to_string_lossy().into_owned(), ..sdest(&s, false) };
        assert!(run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap_err().starts_with(PASSWORD_REQUIRED));
        run(send_sftp(&d, Some("pp"), &[file("a.nc", "x")])).unwrap();
        assert!(s.root.join("a.nc").exists());
    }

    #[test]
    #[ignore]
    fn sftp_it_refuses_overwrite_all_or_nothing() {
        let s = sshd();
        std::fs::write(s.root.join("b.nc"), "old").unwrap();
        let e = run(send_sftp(&sdest(&s, false), None, &[file("a.nc", "new"), file("b.nc", "new")])).unwrap_err();
        assert_eq!(e, format!("{FILES_EXIST}b.nc"), "{e}");
        assert!(!s.root.join("a.nc").exists());
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "old");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 1);
    }

    #[test]
    #[ignore]
    fn sftp_it_overwrites_when_allowed() {
        let s = sshd();
        std::fs::write(s.root.join("b.nc"), "old").unwrap();
        run(send_sftp(&sdest(&s, true), None, &[file("b.nc", "new")])).unwrap();
        assert_eq!(std::fs::read_to_string(s.root.join("b.nc")).unwrap(), "new");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 1);
    }

    #[test]
    #[ignore]
    fn sftp_it_remote_dir() {
        let s = sshd();
        std::fs::create_dir(s.root.join("prog")).unwrap();
        let mut d = sdest(&s, false);
        d.remote_dir = format!("{}/prog", d.remote_dir);
        run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap();
        assert!(s.root.join("prog/a.nc").exists());
        d.remote_dir = format!("{}/absent", s.root.display());
        assert!(run(send_sftp(&d, None, &[file("a.nc", "x")])).unwrap_err().contains("absent"));
    }

    #[test]
    #[ignore]
    fn sftp_it_wrong_password_never_leaks() {
        let s = sshd();
        let d = Destination { key_path: String::new(), ..sdest(&s, false) };
        let e = run(send_sftp(&d, Some("Wr0ng-pw-42"), &[file("a.nc", "x")])).unwrap_err();
        assert!(e.contains("authentification"), "{e}");
        assert!(!e.contains("Wr0ng-pw-42"), "{e}");
        assert_eq!(std::fs::read_dir(&s.root).unwrap().count(), 0);
    }

    // ---- Serial: pure parts ----

    fn serial_dest() -> Destination {
        Destination { label: "Fanuc".into(), kind: "serial".into(), device: "/dev/ttyUSB0".into(), ..Default::default() }
    }

    #[test]
    fn validates_serial_destinations() {
        let d = checked(&serial_dest()).unwrap();
        assert_eq!((d.baud, d.data_bits, d.parity.as_str(), d.stop_bits, d.flow.as_str(), d.eol.as_str()), (9600, 7, "even", 2, "xonxoff", "crlf"));
        for bad in [
            Destination { device: " ".into(), ..serial_dest() },
            Destination { baud: 0, ..serial_dest() },
            Destination { data_bits: 6, ..serial_dest() },
            Destination { parity: "mark".into(), ..serial_dest() },
            Destination { stop_bits: 3, ..serial_dest() },
            Destination { flow: "dtr".into(), ..serial_dest() },
            Destination { eol: "cr".into(), ..serial_dest() },
            Destination { line_delay_ms: 20_000, ..serial_dest() },
            Destination { leader: 5000, ..serial_dest() },
        ] {
            assert!(checked(&bad).is_err(), "{bad:?}");
        }
        assert!(checked(&Destination { device: "COM3".into(), baud: 115200, data_bits: 8, parity: "none".into(), stop_bits: 1, flow: "rtscts".into(), eol: "lf".into(), ..serial_dest() }).is_ok());
    }

    #[test]
    fn older_dnc_json_gets_serial_defaults() {
        let d: Destination = serde_json::from_str(r#"{"id":"m","label":"x","kind":"ftp","host":"h","port":21}"#).unwrap();
        assert_eq!((d.baud, d.data_bits, d.stop_bits, d.percent), (9600, 7, 2, true));
        assert_eq!(d.flow, "xonxoff");
    }

    #[test]
    fn serial_framing() {
        let d = serial_dest();
        let flat = |c: Vec<Vec<u8>>| String::from_utf8(c.concat()).unwrap();
        assert_eq!(flat(serial_chunks("G0 X0\nM30\n", &d).unwrap()), "%\r\nG0 X0\r\nM30\r\n%\r\n");
        // Already framed (CRLF in, blank lines around): no second `%`.
        assert_eq!(flat(serial_chunks("\n%\r\nO0001\r\nM30\r\n%\r\n\n", &d).unwrap()), "%\r\nO0001\r\nM30\r\n%\r\n");
        let lf = Destination { eol: "lf".into(), percent: false, leader: 3, ..serial_dest() };
        let c = serial_chunks("G0\nM30", &lf).unwrap();
        assert_eq!(c[0], vec![0u8; 3]);
        assert_eq!(flat(c), "\0\0\0G0\nM30\n");
        assert!(serial_chunks("\n \n", &d).is_err());
        assert!(serial_chunks("G0 X0\u{13}\n", &d).unwrap_err().contains("XOFF"));
        assert!(serial_chunks("G0 X0\u{13}\n", &Destination { flow: "rtscts".into(), ..serial_dest() }).is_ok());
    }

    #[test]
    fn serial_refuses_split_programs_before_opening() {
        let st = SerialState::new();
        let e = send_serial(&serial_dest(), &[file("a.nc", "G0"), file("b.nc", "G0")], &st).unwrap_err();
        assert!(e.starts_with(ONE_FILE), "{e}");
        assert!(send_serial(&serial_dest(), &[], &st).is_err());
        assert!(send_serial(&ftp(), &[file("a.nc", "G0")], &st).is_err());
        assert!(!st.progress().active);
        // Absent port: a clear error, and the state is released.
        let e = send_serial(&Destination { device: "/dev/solidus-absent".into(), ..serial_dest() }, &[file("a.nc", "G0")], &st).unwrap_err();
        assert!(e.contains("/dev/solidus-absent"), "{e}");
        assert!(!st.progress().active);
    }

    // ---- Serial: integration with a pseudo-terminal pair (ignored by default) ----
    //
    // Needs socat (container: apt-get install socat). Run:
    //   cd apps/desktop/src-tauri && cargo test dnc::tests::serial_it -- --ignored --test-threads=1
    // socat links two pseudo-terminals: the send opens one, the test plays the machine on the other.

    struct Pty {
        child: std::process::Child,
        a: String,
        b: String,
    }

    impl Drop for Pty {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn pty_pair() -> Pty {
        use std::io::{BufRead, BufReader};
        let mut child = std::process::Command::new("socat")
            .args(["-d", "-d", "pty,raw,echo=0", "pty,raw,echo=0"])
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("socat");
        let mut names = Vec::new();
        let mut err = BufReader::new(child.stderr.take().unwrap());
        while names.len() < 2 {
            let mut line = String::new();
            if err.read_line(&mut line).unwrap() == 0 {
                panic!("socat stopped");
            }
            if let Some(p) = line.split("PTY is ").nth(1) {
                names.push(p.trim().to_string());
            }
            if line.contains("starting data transfer loop") {
                break;
            }
        }
        // Keep draining socat's log so that it never blocks on a full pipe.
        std::thread::spawn(move || {
            let mut sink = String::new();
            while err.read_line(&mut sink).map(|n| n > 0).unwrap_or(false) {
                sink.clear();
            }
        });
        std::thread::sleep(Duration::from_millis(100));
        Pty { child, a: names[0].clone(), b: names[1].clone() }
    }

    fn machine(p: &Pty) -> Box<dyn serialport::SerialPort> {
        serialport::new(p.b.as_str(), 9600).timeout(Duration::from_millis(50)).open().expect("machine side")
    }

    fn read_some(m: &mut dyn serialport::SerialPort, got: &mut Vec<u8>) {
        let mut buf = [0u8; 4096];
        if let Ok(n) = m.read(&mut buf) {
            got.extend_from_slice(&buf[..n]);
        }
    }

    fn program(lines: usize) -> String {
        (0..lines).map(|i| format!("N{i} G1 X{i}.5 Y-{i}.25 F300\n")).collect()
    }

    fn spawn_send(d: Destination, text: String) -> (&'static SerialState, std::thread::JoinHandle<Result<Vec<String>, String>>) {
        let st: &'static SerialState = Box::leak(Box::new(SerialState::new()));
        let h = std::thread::spawn(move || send_serial(&d, &[file("p.nc", &text)], st));
        (st, h)
    }

    #[test]
    #[ignore]
    fn serial_it_content_received_identical() {
        let p = pty_pair();
        let mut m = machine(&p);
        let d = Destination { device: p.a.clone(), leader: 5, ..serial_dest() };
        let text = program(200);
        let expected = serial_chunks(&text, &d).unwrap().concat();
        let (st, h) = spawn_send(d, text);
        let mut got = Vec::new();
        let until = std::time::Instant::now() + Duration::from_secs(10);
        while got.len() < expected.len() && std::time::Instant::now() < until {
            read_some(m.as_mut(), &mut got);
        }
        let r = h.join().unwrap().unwrap();
        assert_eq!(r, vec![format!("{} : p.nc", p.a)]);
        assert_eq!(got, expected);
        assert_eq!(st.progress(), SerialProgress { active: false, sent: expected.len() as u64, total: expected.len() as u64, paused: false });
    }

    #[test]
    #[ignore]
    fn serial_it_xoff_suspends_xon_resumes() {
        let p = pty_pair();
        let mut m = machine(&p);
        let d = Destination { device: p.a.clone(), line_delay_ms: 5, ..serial_dest() };
        let text = program(300);
        let expected = serial_chunks(&text, &d).unwrap().concat();
        let (st, h) = spawn_send(d, text);
        let mut got = Vec::new();
        while got.len() < 400 {
            read_some(m.as_mut(), &mut got);
        }
        m.write_all(&[XOFF]).unwrap();
        m.flush().unwrap();
        let settle = std::time::Instant::now() + Duration::from_millis(300);
        while std::time::Instant::now() < settle {
            read_some(m.as_mut(), &mut got);
        }
        let at_stop = got.len();
        assert!(st.progress().paused, "XOFF seen");
        let wait = std::time::Instant::now() + Duration::from_millis(600);
        while std::time::Instant::now() < wait {
            read_some(m.as_mut(), &mut got);
        }
        assert_eq!(got.len(), at_stop, "nothing sent while stopped");
        assert!(at_stop < expected.len());
        assert!(st.progress().active);
        m.write_all(&[XON]).unwrap();
        m.flush().unwrap();
        let until = std::time::Instant::now() + Duration::from_secs(15);
        while got.len() < expected.len() && std::time::Instant::now() < until {
            read_some(m.as_mut(), &mut got);
        }
        h.join().unwrap().unwrap();
        assert_eq!(got, expected);
    }

    #[test]
    #[ignore]
    fn serial_it_cancel() {
        let p = pty_pair();
        let mut m = machine(&p);
        let d = Destination { device: p.a.clone(), line_delay_ms: 5, ..serial_dest() };
        let text = program(300);
        let total = serial_chunks(&text, &d).unwrap().concat().len();
        let (st, h) = spawn_send(d, text);
        let mut got = Vec::new();
        while got.len() < 200 {
            read_some(m.as_mut(), &mut got);
        }
        st.cancel.store(true, Ordering::SeqCst);
        let e = h.join().unwrap().unwrap_err();
        assert!(e.starts_with(CANCELLED), "{e}");
        let wait = std::time::Instant::now() + Duration::from_millis(300);
        while std::time::Instant::now() < wait {
            read_some(m.as_mut(), &mut got);
        }
        assert!(got.len() < total, "{} of {total}", got.len());
        assert!(!st.progress().active);
        // Cancelled while paused by XOFF too.
        let d = Destination { device: p.a.clone(), line_delay_ms: 5, ..serial_dest() };
        let (st, h) = spawn_send(d, program(300));
        got.clear();
        while got.len() < 200 {
            read_some(m.as_mut(), &mut got);
        }
        m.write_all(&[XOFF]).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(st.progress().paused);
        st.cancel.store(true, Ordering::SeqCst);
        assert!(h.join().unwrap().unwrap_err().starts_with(CANCELLED));
    }
}
