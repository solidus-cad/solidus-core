//! External post-processors brought by the user (CAM workbench): any program or script (Python, Node, an
//! executable) that reads the toolpaths written by Solidus and writes the program of a machine.
//!
//! The page never chooses what runs. A post is registered here: the program is picked in a native file dialog and
//! the full command line is shown in a native confirmation dialog before it is saved in `posts.json` (settings
//! folder). Afterwards the page only names a registered post by its identifier; this module writes the inputs in a
//! folder of its own, builds the command from the saved template and runs it without a shell.
//!
//! Template placeholders: `{apt}` (APT / CLDATA text), `{json}` (Solidus CL input, JSON), `{out}` (file to write).
//! Without `{out}` in the template, the program writes its result on the standard output.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::convert::{make_executable, run_for, tail, WorkDir};

/// A post that runs longer is stopped.
const TIMEOUT: Duration = Duration::from_secs(120);
const FILE: &str = "posts.json";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExternalPost {
    pub id: String,
    pub label: String,
    /// Absolute path of the program or script.
    pub program: String,
    /// Arguments, separated by spaces, with the placeholders.
    pub args: String,
    /// Extension of the program written (".nc", ".h"…).
    pub extension: String,
}

fn store(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join(FILE))
}

fn load(app: &AppHandle) -> Vec<ExternalPost> {
    store(app).and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(app: &AppHandle, posts: &[ExternalPost]) -> Result<(), String> {
    let path = store(app).ok_or("dossier des réglages introuvable")?;
    std::fs::write(path, serde_json::to_vec_pretty(posts).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Template accepted: at least one input placeholder, no unknown placeholder, no line break.
fn checked_args(args: &str) -> Result<String, String> {
    let args = args.trim();
    if args.contains(['\n', '\r']) {
        return Err("arguments sur une seule ligne".into());
    }
    if !args.contains("{apt}") && !args.contains("{json}") {
        return Err("les arguments doivent contenir {apt} ou {json}".into());
    }
    let mut rest = args.replace("{apt}", "").replace("{json}", "").replace("{out}", "");
    rest.retain(|c| c == '{' || c == '}');
    if !rest.is_empty() {
        return Err("seuls {apt}, {json} et {out} sont reconnus".into());
    }
    Ok(args.to_string())
}

fn checked_extension(ext: &str) -> Result<String, String> {
    let e = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if e.is_empty() || e.len() > 8 || !e.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!("extension refusée : {ext}"));
    }
    Ok(format!(".{e}"))
}

/// Interpreter of a script, from its extension; None: the program is run directly.
fn interpreter(program: &Path) -> Option<&'static str> {
    match program.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("py") => Some(if cfg!(windows) { "python" } else { "python3" }),
        Some("js") | Some("mjs") | Some("cjs") => Some("node"),
        _ => None,
    }
}

/// The command shown to the user and run: program (or interpreter + script), then the arguments.
fn command(post: &ExternalPost, apt: &Path, json: &Path, out: &Path) -> (PathBuf, Vec<std::ffi::OsString>) {
    let program = PathBuf::from(&post.program);
    let mut args: Vec<std::ffi::OsString> = Vec::new();
    let exe = match interpreter(&program) {
        Some(i) => {
            args.push(program.clone().into_os_string());
            PathBuf::from(i)
        }
        None => program,
    };
    for token in post.args.split_whitespace() {
        let mut s = token.to_string();
        let mut whole: Option<&Path> = None;
        for (k, p) in [("{apt}", apt), ("{json}", json), ("{out}", out)] {
            if s == k {
                whole = Some(p);
            } else {
                s = s.replace(k, &p.to_string_lossy());
            }
        }
        args.push(whole.map(|p| p.as_os_str().to_os_string()).unwrap_or_else(|| s.into()));
    }
    (exe, args)
}

fn shown_command(post: &ExternalPost) -> String {
    let (exe, args) = command(post, Path::new("{apt}"), Path::new("{json}"), Path::new("{out}"));
    std::iter::once(exe.to_string_lossy().into_owned()).chain(args.iter().map(|a| a.to_string_lossy().into_owned())).collect::<Vec<_>>().join(" ")
}

/// Registered external posts.
#[tauri::command]
pub fn post_programs(app: AppHandle) -> Vec<ExternalPost> {
    load(&app)
}

/// Registers a post: native choice of the program, then native confirmation of the full command. None: cancelled.
#[tauri::command]
pub async fn post_register(app: AppHandle, window: WebviewWindow, label: String, args: String, extension: String) -> Result<Option<ExternalPost>, String> {
    let args = checked_args(&args)?;
    let extension = checked_extension(&extension)?;
    let label = label.trim().chars().take(60).collect::<String>();
    if label.is_empty() {
        return Err("nom manquant".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_parent(&window).set_title("Programme du postprocesseur").pick_file(move |p| {
        let _ = tx.send(p);
    });
    let Some(program) = rx.await.ok().flatten().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let mut posts = load(&app);
    let base: String = label.to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let base = base.trim_matches('-').to_string();
    let base = if base.is_empty() { "post".to_string() } else { base };
    let mut id = base.clone();
    let mut k = 2;
    while posts.iter().any(|p| p.id == id) {
        id = format!("{base}-{k}");
        k += 1;
    }
    let post = ExternalPost { id, label, program: program.to_string_lossy().into_owned(), args, extension };
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(format!(
            "cadycam lancera cette commande à chaque génération de programme avec « {} » :\n\n{}\n\nN'ajoutez qu'un programme dont vous connaissez la provenance : il s'exécute avec vos droits.",
            post.label,
            shown_command(&post)
        ))
        .title("Ajouter un postprocesseur externe")
        .kind(MessageDialogKind::Warning)
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom("Ajouter".into(), "Annuler".into()))
        .show(move |ok| {
            let _ = tx.send(ok);
        });
    if !rx.await.unwrap_or(false) {
        return Ok(None);
    }
    posts.push(post.clone());
    save(&app, &posts)?;
    Ok(Some(post))
}

#[tauri::command]
pub fn post_remove(app: AppHandle, id: String) -> Result<(), String> {
    let mut posts = load(&app);
    posts.retain(|p| p.id != id);
    save(&app, &posts)
}

/// Runs a registered post. Raw body: u32 LE length of the APT text, the APT text, then the JSON input; header
/// `x-post` = identifier. Response: u32 LE length of the log, the log (UTF-8), then the program written.
#[tauri::command]
pub async fn post_run(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("contenu binaire attendu".into());
    };
    let id = request.headers().get("x-post").and_then(|v| v.to_str().ok()).ok_or("postprocesseur non précisé")?.to_string();
    let post = load(&app).into_iter().find(|p| p.id == id).ok_or_else(|| format!("postprocesseur inconnu : {id}"))?;
    let data = data.clone();
    let (bytes, log) = tauri::async_runtime::spawn_blocking(move || execute(&post, &data)).await.map_err(|e| e.to_string())??;
    let mut out = Vec::with_capacity(4 + log.len() + bytes.len());
    out.extend_from_slice(&(log.len() as u32).to_le_bytes());
    out.extend_from_slice(log.as_bytes());
    out.extend_from_slice(&bytes);
    Ok(Response::new(out))
}

fn execute(post: &ExternalPost, data: &[u8]) -> Result<(Vec<u8>, String), String> {
    if data.len() < 4 {
        return Err("entrée incomplète".into());
    }
    let n = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    let (apt, json) = data[4..].split_at_checked(n).ok_or("entrée incomplète")?;
    let program = Path::new(&post.program);
    if !program.is_file() {
        return Err(format!("programme introuvable : {}", post.program));
    }
    if interpreter(program).is_none() {
        make_executable(program);
    }
    let dir = WorkDir::new().map_err(|e| e.to_string())?;
    let apt_path = dir.0.join("input.apt");
    let json_path = dir.0.join("input.json");
    let out_path = dir.0.join(format!("output{}", post.extension));
    std::fs::write(&apt_path, apt).map_err(|e| e.to_string())?;
    std::fs::write(&json_path, json).map_err(|e| e.to_string())?;
    let (exe, args) = command(post, &apt_path, &json_path, &out_path);
    let refs: Vec<&std::ffi::OsStr> = args.iter().map(|a| a.as_os_str()).collect();
    let (ok, stdout, stderr) = run_for(&exe, &refs, &dir.0, TIMEOUT, None)?;
    let log = tail(&stderr);
    if !ok {
        let mut all = stdout.clone();
        all.extend_from_slice(&stderr);
        let t = tail(&all);
        return Err(if t.is_empty() { format!("{} : échec", post.label) } else { t });
    }
    let bytes = if post.args.contains("{out}") { std::fs::read(&out_path).map_err(|_| format!("{} n'a pas écrit {{out}}", post.label))? } else { stdout };
    if bytes.is_empty() {
        return Err(format!("{} n'a rien écrit", post.label));
    }
    Ok((bytes, log))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(program: &str, args: &str) -> ExternalPost {
        ExternalPost { id: "t".into(), label: "Test".into(), program: program.into(), args: args.into(), extension: ".nc".into() }
    }

    fn input(apt: &str, json: &str) -> Vec<u8> {
        let mut d = (apt.len() as u32).to_le_bytes().to_vec();
        d.extend_from_slice(apt.as_bytes());
        d.extend_from_slice(json.as_bytes());
        d
    }

    #[test]
    fn arguments_template() {
        assert!(checked_args("{apt} {out}").is_ok());
        assert!(checked_args("--in={json}").is_ok());
        assert!(checked_args("{out}").is_err());
        assert!(checked_args("{apt} {home}").is_err());
        assert!(checked_args("{apt}\nrm").is_err());
        assert_eq!(checked_extension("NC").unwrap(), ".nc");
        assert!(checked_extension("../x").is_err());
    }

    #[test]
    fn placeholders_replaced_without_shell() {
        let p = post("/opt/posts/my post.py", "--in={apt} {json} -o {out}");
        let (exe, args) = command(&p, Path::new("/tmp/a b/input.apt"), Path::new("/tmp/i.json"), Path::new("/tmp/o.nc"));
        assert_eq!(exe, PathBuf::from(if cfg!(windows) { "python" } else { "python3" }));
        let args: Vec<String> = args.iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["/opt/posts/my post.py", "--in=/tmp/a b/input.apt", "/tmp/i.json", "-o", "/tmp/o.nc"]);
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_script_reading_the_apt_and_writing_out() {
        let dir = WorkDir::new().unwrap();
        let script = dir.0.join("post.sh");
        std::fs::write(&script, "#!/bin/sh\ngrep GOTO \"$1\" | sed 's/GOTO\\//G1 /' > \"$2\"\necho done >&2\n").unwrap();
        let (bytes, log) = execute(&post(script.to_str().unwrap(), "{apt} {out}"), &input("RAPID\nGOTO/1,2,3\nEND\n", "{}")).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "G1 1,2,3\n");
        assert_eq!(log, "done");
        // Standard output when there is no {out}.
        let cat = dir.0.join("cat.sh");
        std::fs::write(&cat, "#!/bin/sh\ncat \"$1\"\n").unwrap();
        let (bytes, _) = execute(&post(cat.to_str().unwrap(), "{json}"), &input("X", "{\"a\":1}")).unwrap();
        assert_eq!(bytes, b"{\"a\":1}");
        // Failure: its output is the message.
        let fail = dir.0.join("fail.sh");
        std::fs::write(&fail, "#!/bin/sh\necho 'outil inconnu' >&2\nexit 2\n").unwrap();
        assert_eq!(execute(&post(fail.to_str().unwrap(), "{apt}"), &input("", "")).unwrap_err(), "outil inconnu");
        assert!(execute(&post("/nonexistent/post", "{apt}"), &input("", "")).unwrap_err().contains("introuvable"));
    }
}
