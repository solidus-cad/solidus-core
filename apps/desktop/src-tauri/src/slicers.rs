//! Slicers installed on the computer (3D printing module): PrusaSlicer, UltiMaker Cura, Bambu Studio, OrcaSlicer.
//!
//! The page never chooses what runs: it names a slicer of the fixed list below; this module looks for its program in
//! the usual install places only (PATH and Flatpak exports on Linux, Program Files on Windows, /Applications on
//! macOS), writes the 3MF sent by the page in a folder of its own and opens it with that program, without a shell.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};

struct Known {
    id: &'static str,
    label: &'static str,
    /// Linux: program names looked for in PATH, then Flatpak application id.
    names: &'static [&'static str],
    flatpak: &'static str,
    /// Windows: folder under Program Files (prefix when it ends with '*') and program name(s).
    windows_dir: &'static str,
    windows_exe: &'static [&'static str],
    /// macOS: application bundle(s) in /Applications.
    mac_apps: &'static [&'static str],
}

const KNOWN: &[Known] = &[
    Known {
        id: "prusaslicer",
        label: "PrusaSlicer",
        names: &["prusa-slicer", "PrusaSlicer"],
        flatpak: "com.prusa3d.PrusaSlicer",
        windows_dir: "Prusa3D\\PrusaSlicer",
        windows_exe: &["prusa-slicer.exe"],
        mac_apps: &["PrusaSlicer.app", "Original Prusa Drivers/PrusaSlicer.app"],
    },
    Known {
        id: "cura",
        label: "UltiMaker Cura",
        names: &["ultimaker-cura", "UltiMaker-Cura", "cura"],
        flatpak: "com.ultimaker.cura",
        windows_dir: "UltiMaker Cura*",
        windows_exe: &["UltiMaker-Cura.exe", "Cura.exe"],
        mac_apps: &["UltiMaker Cura.app", "Ultimaker Cura.app"],
    },
    Known {
        id: "bambustudio",
        label: "Bambu Studio",
        names: &["bambu-studio", "BambuStudio"],
        flatpak: "com.bambulab.BambuStudio",
        windows_dir: "Bambu Studio",
        windows_exe: &["bambu-studio.exe"],
        mac_apps: &["BambuStudio.app", "Bambu Studio.app"],
    },
    Known {
        id: "orcaslicer",
        label: "OrcaSlicer",
        names: &["orca-slicer", "OrcaSlicer"],
        flatpak: "io.github.softfever.OrcaSlicer",
        windows_dir: "OrcaSlicer",
        windows_exe: &["orca-slicer.exe", "OrcaSlicer.exe"],
        mac_apps: &["OrcaSlicer.app"],
    },
];

/// How to open a file: program and the arguments before the file.
struct Launch {
    program: PathBuf,
    args: Vec<OsString>,
}

#[allow(dead_code)]
fn in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(name)).find(|p| p.is_file())
}

#[allow(unused_variables)]
fn find(k: &Known) -> Option<Launch> {
    #[cfg(target_os = "linux")]
    {
        if let Some(p) = k.names.iter().find_map(|n| in_path(n)) {
            return Some(Launch { program: p, args: vec![] });
        }
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let exports = [Some(PathBuf::from("/var/lib/flatpak/exports/bin")), home.map(|h| h.join(".local/share/flatpak/exports/bin"))];
        for dir in exports.into_iter().flatten() {
            let p = dir.join(k.flatpak);
            if p.is_file() {
                return Some(Launch { program: p, args: vec![] });
            }
        }
        None
    }
    #[cfg(target_os = "windows")]
    {
        let roots: Vec<PathBuf> = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(|v| std::env::var_os(v)).map(PathBuf::from).collect();
        for root in roots {
            let dirs: Vec<PathBuf> = match k.windows_dir.strip_suffix('*') {
                // Cura installs in a folder named after its version ("UltiMaker Cura 5.9.0"): the newest first.
                Some(prefix) => {
                    let mut found: Vec<PathBuf> = std::fs::read_dir(&root)
                        .into_iter()
                        .flatten()
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.to_lowercase().starts_with(&prefix.to_lowercase())))
                        .collect();
                    found.sort();
                    found.reverse();
                    found
                }
                None => vec![root.join(k.windows_dir)],
            };
            for d in dirs {
                if let Some(p) = k.windows_exe.iter().map(|e| d.join(e)).find(|p| p.is_file()) {
                    return Some(Launch { program: p, args: vec![] });
                }
            }
        }
        k.names.iter().find_map(|n| in_path(&format!("{n}.exe"))).map(|p| Launch { program: p, args: vec![] })
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Applications"));
        for dir in [Some(PathBuf::from("/Applications")), home].into_iter().flatten() {
            if let Some(app) = k.mac_apps.iter().map(|a| dir.join(a)).find(|p| p.is_dir()) {
                return Some(Launch { program: PathBuf::from("/usr/bin/open"), args: vec!["-a".into(), app.into_os_string()] });
            }
        }
        None
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    None
}

#[derive(Serialize)]
pub struct SlicerInfo {
    id: &'static str,
    label: &'static str,
}

/// Slicers found on this computer.
#[tauri::command]
pub fn slicer_list() -> Vec<SlicerInfo> {
    KNOWN.iter().filter(|k| find(k).is_some()).map(|k| SlicerInfo { id: k.id, label: k.label }).collect()
}

/// File name kept from the name given by the page: letters, digits, spaces, '-' and '_', 60 characters at most.
fn safe_name(name: &str) -> String {
    let s: String = name.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_')).take(60).collect();
    let s = s.trim();
    if s.is_empty() { "plateau".into() } else { s.into() }
}

fn folder() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("cadycam-print");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Opens a 3MF in a slicer. Raw body: the 3MF; headers `x-slicer` (identifier of the list) and `x-name` (file name).
#[tauri::command]
pub fn slicer_open(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("contenu binaire attendu".into());
    };
    // 3MF: a ZIP package.
    if data.len() < 4 || &data[..4] != b"PK\x03\x04" {
        return Err("fichier 3MF attendu".into());
    }
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let id = header("x-slicer").ok_or("trancheur non précisé")?;
    let known = KNOWN.iter().find(|k| k.id == id).ok_or_else(|| format!("trancheur inconnu : {id}"))?;
    let launch = find(known).ok_or_else(|| format!("{} introuvable", known.label))?;
    let name = safe_name(&header("x-name").unwrap_or_default());
    let path = folder()?.join(format!("{name}.3mf"));
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    open_with(&launch, &path)?;
    Ok(path.to_string_lossy().into_owned())
}

fn open_with(l: &Launch, file: &Path) -> Result<(), String> {
    let mut cmd = Command::new(&l.program);
    cmd.args(&l.args).arg(file).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // The slicer outlives the request: it is not waited for.
    cmd.spawn().map(|_| ()).map_err(|e| format!("{} : {e}", l.program.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned() {
        assert_eq!(safe_name("Pièce 1/../../etc"), "Pièce 1etc");
        assert_eq!(safe_name("  "), "plateau");
        assert_eq!(safe_name(&"a".repeat(80)).len(), 60);
    }

    #[test]
    fn ids_are_unique() {
        let mut ids: Vec<_> = KNOWN.iter().map(|k| k.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), KNOWN.len());
    }
}
