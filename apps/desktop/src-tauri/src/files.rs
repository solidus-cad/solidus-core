//! Document files (parts, assemblies, drawings): an assembly references its parts by their path, so the
//! interface reads and writes neighboring files (see apps/web/src/docfiles/fs.ts).
//! Only document extensions are accessible: the rest of the disk stays out of the page's reach.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const EXTENSIONS: [&str; 4] = ["vpart", "vasm", "vdrw", "vcam"];
/// Documents, and the packs exported as zip archives (never read back through this API).
const WRITABLE: [&str; 5] = ["vpart", "vasm", "vdrw", "vcam", "zip"];

fn checked_among(path: &str, allowed: &[&str]) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let ext = p.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if !p.is_absolute() || !allowed.contains(&ext.as_str()) {
        return Err(format!("path refused: {path}"));
    }
    Ok(p)
}

/// Files of a project kept alongside the documents: project data (`.cadycam/`), unfolded documents
/// (`Name.vpart.d/`, see modules/project/src/engine/unfold.ts) and the git files of the project root.
fn project_file(path: &str) -> Option<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return None;
    }
    let names: Vec<String> = p.components().filter_map(|c| c.as_os_str().to_str().map(str::to_ascii_lowercase)).collect();
    let name = names.last()?;
    let inside = names[..names.len() - 1].iter().any(|n| n == ".cadycam" || [".vpart.d", ".vasm.d", ".vdrw.d", ".vcam.d"].iter().any(|e| n.ends_with(e)));
    (inside || name == ".gitattributes" || name == ".gitignore").then_some(p)
}

fn checked(path: &str) -> Result<PathBuf, String> {
    checked_among(path, &EXTENSIONS).or_else(|e| project_file(path).ok_or(e))
}

/// Documents only (command line, file associations).
fn checked_document(path: &str) -> Result<PathBuf, String> {
    checked_among(path, &EXTENSIONS)
}

fn shown(p: PathBuf) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// Decodes `encodeURIComponent` output (`x-path` header).
fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fs_read(path: String) -> Result<Response, String> {
    let p = checked(&path)?;
    tauri::async_runtime::spawn_blocking(move || std::fs::read(&p))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
        .map_err(|e| format!("{path} : {e}"))
}

/// Raw body = content; path in the `x-path` header. Writes to a temporary file, then renames it:
/// an interrupted save never leaves a half-written document behind.
#[tauri::command]
pub async fn fs_write(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("contenu binaire attendu".into());
    };
    let header = request.headers().get("x-path").ok_or("missing x-path header")?.to_str().map_err(|e| e.to_string())?;
    let path = percent_decode(header)?;
    let p = checked_among(&path, &WRITABLE).or_else(|e| project_file(&path).ok_or(e))?;
    if !no_link_below_project(&p) {
        return Err(format!("path refused: {path}"));
    }
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || -> std::io::Result<()> {
        if let Some(dir) = p.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut tmp = p.clone().into_os_string();
        tmp.push(".tmp-solidus");
        let tmp = PathBuf::from(tmp);
        std::fs::write(&tmp, &data)?;
        std::fs::rename(&tmp, &p)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{path} : {e}"))
}

/// Files that can be removed: those of an unfolded document (`Name.vpart.d/…`, a feature deleted from the document
/// leaves no stale file behind) and those of the project cache (`.cadycam/cache/…`, kept under its size cap).
fn removable(p: &Path) -> bool {
    let dirs: Vec<String> = p.parent().into_iter().flat_map(|d| d.components()).filter_map(|c| c.as_os_str().to_str().map(str::to_ascii_lowercase)).collect();
    let in_unfolded = dirs.iter().any(|n| [".vpart.d", ".vasm.d", ".vdrw.d", ".vcam.d"].iter().any(|e| n.ends_with(e)));
    let in_cache = dirs.windows(2).any(|w| w[0] == ".cadycam" && w[1] == "cache");
    in_unfolded || in_cache
}

/// No symbolic link from the first project folder of the path (`.cadycam`, `Name.vpart.d`) down: a link checked out
/// from a repository must not lead a write or a removal elsewhere on the disk.
fn no_link_below_project(p: &Path) -> bool {
    let mut cur = PathBuf::new();
    let mut inside = false;
    for c in p.components() {
        cur.push(c);
        let n = c.as_os_str().to_str().map(str::to_ascii_lowercase).unwrap_or_default();
        inside = inside || n == ".cadycam" || [".vpart.d", ".vasm.d", ".vdrw.d", ".vcam.d"].iter().any(|e| n.ends_with(e));
        if inside && std::fs::symlink_metadata(&cur).is_ok_and(|m| m.file_type().is_symlink()) {
            return false;
        }
    }
    true
}

/// Removes a file of an unfolded document or of the project cache (`removable`). Nothing else can be removed.
#[tauri::command]
pub fn fs_remove(path: String) -> Result<(), String> {
    let p = project_file(&path).ok_or_else(|| format!("path refused: {path}"))?;
    if !removable(&p) || !no_link_below_project(&p) {
        return Err(format!("path refused: {path}"));
    }
    match std::fs::remove_file(&p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{path} : {e}")),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn fs_exists(path: String) -> bool {
    checked(&path).map(|p| p.is_file()).unwrap_or(false)
}

#[derive(Deserialize)]
pub struct Filter {
    name: String,
    exts: Vec<String>,
}

/// File dialog, modal to the window that asked for it.
fn file_dialog(app: &AppHandle, window: &WebviewWindow, filters: &[Filter]) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let mut d = app.dialog().file().set_parent(window);
    for f in filters {
        let exts: Vec<&str> = f.exts.iter().map(String::as_str).collect();
        d = d.add_filter(&f.name, &exts);
    }
    d
}

#[tauri::command]
pub async fn fs_pick_open(app: AppHandle, window: WebviewWindow, filters: Vec<Filter>) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    file_dialog(&app, &window, &filters).pick_file(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok()).map(shown)
}

#[tauri::command]
pub async fn fs_pick_save(app: AppHandle, window: WebviewWindow, name: String, dir: Option<String>, filters: Vec<Filter>) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut d = file_dialog(&app, &window, &filters).set_file_name(&name);
    if let Some(dir) = dir.as_deref().map(Path::new).filter(|d| d.is_dir()) {
        d = d.set_directory(dir);
    }
    d.save_file(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok()).map(shown)
}

#[tauri::command]
pub async fn fs_pick_dir(app: AppHandle, window: WebviewWindow) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    file_dialog(&app, &window, &[]).pick_folder(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok()).map(shown)
}

/// Default folder of the team projects: `<Documents>/cadycam/Projets` (opening or joining a project needs no picker).
/// Only the path is returned; the folder is created by the first write in it.
#[tauri::command]
pub fn fs_projects_dir(app: AppHandle) -> Option<String> {
    use tauri::Manager;
    let docs = app.path().document_dir().ok().or_else(|| app.path().home_dir().ok())?;
    Some(shown(docs.join("cadycam").join("Projets")))
}

/// Documents passed on the command line: double-click in the file manager (file associations of tauri.conf.json,
/// `cad-desktop "C:\…\a.vpart"` on Windows, `cad-desktop %F` on Linux), or a second launch forwarded by the
/// single-instance plugin (main.rs). Relative paths are resolved against `cwd`; anything else is ignored.
/// Also kept as they are: links `cadycam://model/<uuid>` (community model, "Open in the desktop app" on the website;
/// URL scheme registered by the installers), and `file://` URLs (Linux `%U`) are turned back into paths.
pub fn documents_in(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for a in args.into_iter().filter(|a| !a.starts_with('-')) {
        if let Some(link) = model_link(&a) {
            out.push(link);
            continue;
        }
        if let Some(link) = project_link(&a) {
            out.push(link);
            continue;
        }
        let a = file_url_path(&a).unwrap_or(a);
        let p = PathBuf::from(a);
        let p = if p.is_absolute() { p } else { cwd.join(p) };
        if p.is_file() {
            if let Ok(c) = checked_document(&p.to_string_lossy()) {
                out.push(shown(c));
            }
        }
    }
    out
}

/// `cadycam://model/<uuid>` (a trailing slash allowed), normalized; None for anything else.
fn model_link(a: &str) -> Option<String> {
    let rest = a.strip_prefix("cadycam://model/")?.trim_end_matches('/');
    let ok = rest.len() == 36 && rest.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    ok.then(|| format!("cadycam://model/{}", rest.to_ascii_lowercase()))
}

/// `cadycam://project/<uuid>[?doc=…&v=…]` or `cadycam://repo?url=<percent-encoded https address>[&doc=…&v=…]`
/// ("Open in cadycam" badge of a README, permalink of a version): kept as it is when its characters are those of a
/// query string; the project module parses and checks it again, and asks before opening anything. None otherwise.
fn project_link(a: &str) -> Option<String> {
    let query_ok = |q: &str| q.len() <= 2048 && q.chars().all(|c| c.is_ascii_alphanumeric() || "._~%&=+-".contains(c));
    if let Some(rest) = a.strip_prefix("cadycam://project/") {
        let (id, query) = rest.split_once('?').unwrap_or((rest, ""));
        let id = id.trim_end_matches('/');
        let ok = id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') && query_ok(query);
        return ok.then(|| if query.is_empty() { format!("cadycam://project/{}", id.to_ascii_lowercase()) } else { format!("cadycam://project/{}?{query}", id.to_ascii_lowercase()) });
    }
    let query = a.strip_prefix("cadycam://repo?").or_else(|| a.strip_prefix("cadycam://repo/?"))?;
    (query.contains("url=https%3A%2F%2F") && query_ok(query)).then(|| format!("cadycam://repo?{query}"))
}

/// Path of a `file://` URL (percent-decoded), None for anything else.
fn file_url_path(a: &str) -> Option<String> {
    let rest = a.strip_prefix("file://")?;
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let s = String::from_utf8(out).ok()?;
    // file:///C:/… on Windows.
    Some(if s.len() > 2 && s.as_bytes()[0] == b'/' && s.as_bytes()[2] == b':' { s[1..].to_string() } else { s })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_links_and_file_urls() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        let dir = std::env::temp_dir();
        let found = documents_in([format!("cadycam://model/{}/", id.to_uppercase()), "cadycam://model/../x".into(), "cadycam://other".into()], &dir);
        assert_eq!(found, vec![format!("cadycam://model/{id}")]);
        assert_eq!(file_url_path("file:///home/a%20b/c.vpart").as_deref(), Some("/home/a b/c.vpart"));
        assert!(project_file("/p/.cadycam/project.json").is_some());
        assert!(project_file("/p/a.vpart.d/features/x.json").is_some());
        assert!(project_file("/p/.gitignore").is_some());
        assert!(project_file("/p/.cadycam/../../etc/passwd").is_none());
        assert!(project_file("/p/a.vpart.d").is_none());
        assert!(project_file("relative/.cadycam/x.json").is_none());
        assert!(removable(Path::new("/p/a.vpart.d/features/x.json")));
        assert!(removable(Path::new("/p/.cadycam/cache/derived/ab/x.bin")));
        assert!(!removable(Path::new("/p/.cadycam/project.json")));
        assert!(!removable(Path::new("/p/.cadycam/versions/d/x.json")));
        assert!(!removable(Path::new("/p/cache/x.json")));
        assert_eq!(file_url_path("file:///C:/x/y.vasm").as_deref(), Some("C:/x/y.vasm"));
        assert_eq!(file_url_path("/plain"), None);
    }

    #[test]
    fn project_links_are_kept_checked() {
        let id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
        assert_eq!(project_link(&format!("cadycam://project/{id}")).as_deref(), Some("cadycam://project/0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert_eq!(project_link(&format!("cadycam://project/{id}?doc=d1&v=abc")).as_deref(), Some("cadycam://project/0f8fad5b-d9cb-469f-a165-70867728950e?doc=d1&v=abc"));
        assert_eq!(project_link("cadycam://repo?url=https%3A%2F%2Fgithub.com%2Fa%2Fb&doc=d&v=1").as_deref(), Some("cadycam://repo?url=https%3A%2F%2Fgithub.com%2Fa%2Fb&doc=d&v=1"));
        assert_eq!(project_link("cadycam://project/../../etc"), None);
        assert_eq!(project_link(&format!("cadycam://project/{id}?doc=\"x\"")), None);
        assert_eq!(project_link("cadycam://repo?url=file%3A%2F%2F%2Fetc"), None);
        assert_eq!(project_link("cadycam://other"), None);
    }

    const DIR: &str = if cfg!(windows) { "C:/p/" } else { "/p/" };

    #[test]
    fn documents_are_readable_and_writable() {
        for ext in ["vpart", "vasm", "vdrw", "vcam"] {
            let path = format!("{DIR}a.{ext}");
            assert!(checked(&path).is_ok(), "{path}");
            assert!(checked_among(&path, &WRITABLE).is_ok(), "{path}");
        }
    }

    #[test]
    fn packs_are_write_only_and_other_files_refused() {
        let pack = format!("{DIR}a.zip");
        assert!(checked(&pack).is_err());
        assert!(checked_among(&pack, &WRITABLE).is_ok());
        assert!(checked(&format!("{DIR}a.exe")).is_err());
        assert!(checked("a.vpart").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn no_write_through_a_linked_project_folder() {
        let dir = std::env::temp_dir().join(format!("solidus-link-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join("a.vpart.d")).unwrap();
        assert!(!no_link_below_project(&dir.join("a.vpart.d/features/x.json")));
        assert!(no_link_below_project(&dir.join("b.vpart.d/features/x.json")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn documents_from_the_command_line() {
        let dir = std::env::temp_dir().join(format!("solidus-args-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.vpart"), b"x").unwrap();
        std::fs::write(dir.join("b.txt"), b"x").unwrap();
        let args = ["a.vpart", "b.txt", "missing.vasm", "--flag"].map(String::from);
        let found = documents_in(args, &dir);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found, vec![shown(dir.join("a.vpart"))]);
    }
}
