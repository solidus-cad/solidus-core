//! Settings read from `cad.config.toml` (root of the installation folder, see the template at the root of the repository;
//! settings folder of the application on Linux and in the Microsoft Store edition, whose installation folder is
//! read-only). Any missing key takes its default value: a file from an older version remains valid.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

pub const FILE_NAME: &str = "cad.config.toml";
/// Template installed next to the executable, replaced in every version.
const DEFAULT_FILE_NAME: &str = "cad.config.default.toml";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Config {
    #[cfg(feature = "official")]
    pub library: Library,
    #[cfg(feature = "official")]
    pub updates: Updates,
    pub network: Network,
    pub ui: Ui,
    pub exchange: Exchange,
}

/// Exchange with other CAD applications (src/convert.rs).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Exchange {
    /// Absolute path of the external converter (cadmpeg); empty: `cadmpeg` looked up in the PATH.
    pub converter: String,
}

/// Server of the official builds (`[library]`, read by the account module).
#[cfg(feature = "official")]
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct Library {
    pub url: String,
    pub id: String,
    pub retries: u32,
    /// Authentication service (GoTrue); empty: sign in with a pasted token.
    pub auth_url: String,
}

#[cfg(feature = "official")]
impl Default for Library {
    fn default() -> Self {
        // Server of the official builds, set at build time by their release script.
        let url = option_env!("CAD_LIBRARY_URL").unwrap_or_default();
        let auth_url = option_env!("CAD_AUTH_URL").unwrap_or_default();
        Self { url: url.into(), id: "cad-library".into(), retries: 1, auth_url: auth_url.into() }
    }
}

/// Updates of the official builds (`[updates]`).
#[cfg(feature = "official")]
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct Updates {
    pub enabled: bool,
    pub endpoint: String,
    pub check_on_startup: bool,
}

/// Package manager that installed the application and updates it (Microsoft Store, Flatpak, Snap, or a distribution
/// package that ships `/usr/share/solidus/package-manager`, e.g. AUR): the built-in updater then stays off.
#[cfg_attr(not(feature = "official"), allow(dead_code))]
pub fn package_manager() -> Option<String> {
    // Microsoft Store (MSIX package or `store` build, see store.rs).
    if crate::store::active() {
        return Some("msstore".into());
    }
    if std::env::var_os("FLATPAK_ID").is_some() {
        return Some("flatpak".into());
    }
    if std::env::var_os("SNAP").is_some() {
        return Some("snap".into());
    }
    if cfg!(target_os = "linux") {
        if let Ok(text) = std::fs::read_to_string("/usr/share/solidus/package-manager") {
            let name = text.lines().next().unwrap_or_default().trim();
            return Some(if name.is_empty() { "package".into() } else { name.into() });
        }
    }
    None
}

#[cfg(feature = "official")]
impl Default for Updates {
    fn default() -> Self {
        // Update manifest, set at build time by the release script.
        let endpoint = option_env!("CAD_UPDATE_ENDPOINT").unwrap_or_default();
        Self { enabled: true, endpoint: endpoint.into(), check_on_startup: true }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Network {
    pub proxy: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct Ui {
    pub language: String,
    /// "integrated": menus and search in the title bar (window drawn by the interface, see windows.rs);
    /// "system": title bar of the operating system above the menu bar.
    pub title_bar: String,
}

impl Default for Ui {
    fn default() -> Self {
        Self { language: "auto".into(), title_bar: "integrated".into() }
    }
}

impl Ui {
    pub fn integrated_title_bar(&self) -> bool {
        self.title_bar != "system"
    }
}

impl Config {
    /// Settings used by the interface, injected into `window.__CAD_CONFIG__` (see apps/web/src/desktop.ts).
    pub fn frontend(&self, version: &str) -> Value {
        #[allow(unused_mut)]
        let mut v = json!({
            "desktop": { "version": version, "hostname": hostname() },
            "ui": { "language": self.ui.language },
        });
        #[cfg(feature = "official")]
        {
            v["library"] = json!({ "url": self.library.url, "id": self.library.id, "retries": self.library.retries, "authUrl": self.library.auth_url });
            let managed_by = package_manager();
            v["updates"] = json!({
                "enabled": self.updates.enabled && managed_by.is_none(),
                "checkOnStartup": self.updates.check_on_startup,
                "managedBy": managed_by,
            });
        }
        v
    }
}

/// Computer name (floating license: the name, e.g. "PC-ATELIER", is shown to colleagues).
fn hostname() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default()
}

pub struct Loaded {
    pub config: Config,
    /// Message to show the user (unreadable or invalid file); default values apply.
    pub error: Option<String>,
}

/// Folders that may hold the settings, and the folder where the user's file is created (Store edition only).
struct Places {
    /// `CAD_CONFIG`: file given explicitly.
    env: Option<PathBuf>,
    exe_dir: Option<PathBuf>,
    config_dir: Option<PathBuf>,
    resource_dir: Option<PathBuf>,
    /// `tauri dev`: root of the repository.
    dev_root: Option<PathBuf>,
    linux: bool,
    store: bool,
}

impl Places {
    fn of(app: &AppHandle) -> Self {
        Self {
            env: std::env::var_os("CAD_CONFIG").map(PathBuf::from),
            exe_dir: std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)),
            config_dir: app.path().app_config_dir().ok(),
            resource_dir: app.path().resource_dir().ok(),
            dev_root: cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")),
            linux: cfg!(target_os = "linux"),
            store: crate::store::active(),
        }
    }

    /// Candidate files, from highest to lowest priority.
    fn candidates(&self) -> Vec<PathBuf> {
        let mut list: Vec<PathBuf> = self.env.iter().cloned().collect();
        let mut dirs = Vec::new();
        // Store edition: the settings folder comes first (the package folder is read-only and holds only the template).
        if !self.store {
            dirs.extend(self.exe_dir.clone());
        }
        // Linux: the installation folder (/usr/bin, /usr/lib/Solidus) is owned by root; settings live in ~/.config.
        // Store: C:\Program Files\WindowsApps\… is read-only; settings live in %APPDATA%\<identifier>.
        if self.linux || self.store {
            dirs.extend(self.config_dir.clone());
        }
        dirs.extend(self.resource_dir.clone());
        dirs.extend(self.dev_root.clone());
        list.extend(dirs.iter().map(|d| d.join(FILE_NAME)));
        // The template, wherever it is (the Store package has it in its resource folder).
        if self.store {
            dirs.extend(self.exe_dir.clone());
        }
        list.extend(dirs.iter().map(|d| d.join(DEFAULT_FILE_NAME)));
        dedup(list)
    }

    /// Store edition: the user's `cad.config.toml` in the settings folder, created once from the template (as the
    /// NSIS installer does in the installation folder, windows/hooks.nsh). `None` elsewhere.
    fn user_file(&self) -> Option<(PathBuf, Option<PathBuf>)> {
        if !self.store || self.env.is_some() {
            return None;
        }
        let file = self.config_dir.as_ref()?.join(FILE_NAME);
        let template = [&self.resource_dir, &self.exe_dir].into_iter().flatten().map(|d| d.join(DEFAULT_FILE_NAME)).find(|p| p.is_file());
        Some((file, template))
    }
}

fn dedup(list: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::with_capacity(list.len());
    for p in list {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// Creates `file` from `template` if it does not exist yet (never overwrites the user's settings).
fn create_from_template(file: &std::path::Path, template: Option<&std::path::Path>) -> std::io::Result<bool> {
    if file.exists() {
        return Ok(false);
    }
    let Some(template) = template else { return Ok(false) };
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::copy(template, file)?;
    Ok(true)
}

pub fn load(app: &AppHandle) -> Loaded {
    let places = Places::of(app);
    if let Some((file, template)) = places.user_file() {
        if let Err(e) = create_from_template(&file, template.as_deref()) {
            eprintln!("[config] {}: {e}", file.display());
        }
    }
    #[allow(unused_mut)]
    let mut loaded = read_first(&places.candidates());
    // Store edition: updates come from the Store, whatever the file says.
    #[cfg(feature = "official")]
    if places.store {
        loaded.config.updates.enabled = false;
    }
    loaded
}

fn read_first(candidates: &[PathBuf]) -> Loaded {
    let Some(path) = candidates.iter().find(|p| p.is_file()) else {
        return Loaded { config: Config::default(), error: None };
    };
    let parsed = std::fs::read_to_string(&path)
        .map_err(|e| e.to_string())
        .and_then(|text| toml::from_str::<Config>(&text).map_err(|e| e.to_string()));
    match parsed {
        Ok(config) => Loaded { config, error: None },
        Err(e) => Loaded {
            config: Config::default(),
            error: Some(format!(
                "Le fichier de paramètres est invalide ; les valeurs par défaut sont utilisées.\nThe settings file is invalid; the default values are used.\n\n{}\n\n{e}",
                path.display()
            )),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn places(store: bool, linux: bool) -> Places {
        Places {
            env: None,
            exe_dir: Some(PathBuf::from("/inst")),
            config_dir: Some(PathBuf::from("/cfg")),
            resource_dir: Some(PathBuf::from("/inst")),
            dev_root: None,
            linux,
            store,
        }
    }

    fn strs(list: Vec<PathBuf>) -> Vec<String> {
        list.into_iter().map(|p| p.to_string_lossy().replace('\\', "/")).collect()
    }

    #[test]
    fn nsis_reads_the_installation_folder_first() {
        assert_eq!(strs(places(false, false).candidates()), ["/inst/cad.config.toml", "/inst/cad.config.default.toml"]);
        assert!(places(false, false).user_file().is_none());
    }

    #[test]
    fn linux_reads_the_installation_folder_then_the_settings_folder() {
        assert_eq!(
            strs(places(false, true).candidates()),
            ["/inst/cad.config.toml", "/cfg/cad.config.toml", "/inst/cad.config.default.toml", "/cfg/cad.config.default.toml"]
        );
    }

    #[test]
    fn store_reads_the_settings_folder_first_and_creates_the_file_there() {
        let p = places(true, false);
        assert_eq!(strs(p.candidates()), ["/cfg/cad.config.toml", "/inst/cad.config.toml", "/cfg/cad.config.default.toml", "/inst/cad.config.default.toml"]);
        let (file, _) = p.user_file().unwrap();
        assert_eq!(file, PathBuf::from("/cfg").join(FILE_NAME));
    }

    #[test]
    fn explicit_file_comes_first_and_is_never_created() {
        let mut p = places(true, false);
        p.env = Some(PathBuf::from("/x/my.toml"));
        assert_eq!(strs(p.candidates())[0], "/x/my.toml");
        assert!(p.user_file().is_none());
    }

    #[test]
    fn user_file_created_once_from_the_template() {
        let dir = std::env::temp_dir().join(format!("cad-config-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let template = dir.join("inst").join(DEFAULT_FILE_NAME);
        std::fs::create_dir_all(template.parent().unwrap()).unwrap();
        std::fs::write(&template, "[ui]\nlanguage = \"en\"\n").unwrap();
        let file = dir.join("cfg").join(FILE_NAME);
        assert!(create_from_template(&file, Some(&template)).unwrap());
        std::fs::write(&file, "[ui]\nlanguage = \"fr\"\n").unwrap();
        // Second start: the user's settings are kept.
        assert!(!create_from_template(&file, Some(&template)).unwrap());
        assert!(std::fs::read_to_string(&file).unwrap().contains("fr"));
        // No template: nothing created, defaults apply.
        assert!(!create_from_template(&dir.join("other").join(FILE_NAME), None).unwrap());
        let loaded = read_first(&[file.clone()]);
        assert_eq!(loaded.config.ui.language, "fr");
        assert!(loaded.error.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
