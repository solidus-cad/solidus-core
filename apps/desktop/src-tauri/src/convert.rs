//! External CAD converter brought by the user (cadmpeg, https://github.com/cadmpeg/cadmpeg): reads the formats the
//! kernel cannot (Fusion, SolidWorks, Inventor, CATIA, Creo, NX, ACIS, Rhino, OpenUSD) into STEP, and writes STEP
//! to Rhino and OpenUSD. Solidus ships no converter: the user drops the `cadmpeg` binary in the folder of the
//! application (Linux: its settings folder, the installation one being owned by root), or names it in
//! `cad.config.toml` (`[exchange] converter`), otherwise `cadmpeg` is looked up in the PATH.
//!
//! The page never chooses what runs: the executable comes from the settings file, the input formats from the table
//! the converter prints (`cadmpeg formats`, otherwise a fixed list), the output formats from a fixed list, and the
//! files are written by this module in a folder of its own.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

use crate::config::Config;

/// Input extensions accepted when the converter does not list its formats (`cadmpeg formats`, older builds): the
/// readers of cadmpeg 0.6. Otherwise the list is the one of the installed build.
const FALLBACK_INPUTS: [&str; 20] = [
    "f3d", "f3z", "sldprt", "ipt", "iam", "catpart", "prt", "pvz", "sat", "sab", "smt", "smb", "3dm", "usd", "usda", "usdc",
    "usdz", "step", "stp", "cadir",
];
/// Output extensions: STEP for the import, Rhino and OpenUSD for the export (the converter infers the format from it),
/// CADIR (the converter's JSON model) for the product structure of an assembly.
const OUTPUTS: [&str; 7] = ["step", "3dm", "usda", "usdc", "usdz", "igs", "cadir"];
/// Extensions the converter reads through the reader of another one, whose format id is then named (`--from`): a
/// SolidWorks assembly is read by the SolidWorks part reader (cadmpeg 0.6 lists only `.sldprt`).
const VIA_FORMAT: [(&str, &str); 1] = [("sldasm", "sldprt")];
/// Format ids of the fallback list (converter without a format table), for `VIA_FORMAT`.
const FALLBACK_FORMATS: [&str; 1] = ["sldprt"];
/// Size of the machine-readable report (`--report`) kept for the details window.
const REPORT_LIMIT: u64 = 512 * 1024;
/// A conversion that runs longer is stopped (large assemblies take a few minutes at most).
const TIMEOUT: Duration = Duration::from_secs(600);
/// Converter output kept for the message (the end: where errors and loss reports are).
const LOG_LIMIT: usize = 16 * 1024;

fn executable_name() -> &'static str {
    if cfg!(windows) {
        "cadmpeg.exe"
    } else {
        "cadmpeg"
    }
}

/// Folders where a dropped `cadmpeg` binary is picked up, in order: the one of the application, then its settings
/// folder (Linux: the installation folder is owned by root; Store edition: read-only package folder).
fn drop_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)) {
        dirs.push(dir);
    }
    if let Ok(dir) = app.path().app_config_dir() {
        dirs.push(dir);
    }
    dirs
}

/// The folder the import dialog tells the user to drop the binary in (created if missing).
fn drop_dir(app: &AppHandle) -> Option<PathBuf> {
    let dirs = drop_dirs(app);
    // Linux and the Microsoft Store edition: the installation folder is read-only.
    let dir = if cfg!(target_os = "linux") || crate::store::active() { dirs.last() } else { dirs.first() }?.clone();
    let _ = std::fs::create_dir_all(&dir);
    Some(dir)
}

/// The configured converter, or `cadmpeg` dropped in one of `dirs`, or found in the PATH.
fn resolve(config: &Config, dirs: &[PathBuf]) -> Option<PathBuf> {
    let configured = config.exchange.converter.trim();
    if !configured.is_empty() {
        let p = PathBuf::from(configured);
        return p.is_absolute().then_some(p).filter(|p| p.is_file());
    }
    if let Some(p) = dirs.iter().map(|dir| dir.join(executable_name())).find(|p| p.is_file()) {
        make_executable(&p);
        return Some(p);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|dir| dir.join(executable_name())).find(|p| p.is_file())
}

/// A binary just downloaded and dropped in the folder has no execute bit (Unix): it is given one.
pub(crate) fn make_executable(_path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(_path) {
            let mode = meta.permissions().mode();
            if mode & 0o111 == 0 {
                let _ = std::fs::set_permissions(_path, std::fs::Permissions::from_mode(mode | 0o755));
            }
        }
    }
}

pub(crate) fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let start = text.len().saturating_sub(LOG_LIMIT);
    let start = (start..text.len()).find(|&i| text.is_char_boundary(i)).unwrap_or(text.len());
    text[start..].trim().to_string()
}

/// How one run of the converter ended.
struct Ran {
    /// Exit code, None if killed (timeout) or ended by a signal.
    code: Option<i32>,
    success: bool,
    timed_out: bool,
    log: String,
    ms: u64,
}

/// Runs the converter and waits for it, killing it past the timeout. Returns the exit status and its output.
fn run(exe: &Path, args: &[&std::ffi::OsStr], dir: &Path) -> Result<(bool, String), String> {
    let ran = run_full(exe, args, dir)?;
    if ran.timed_out {
        return Err(format!("conversion interrompue après {} s", TIMEOUT.as_secs()));
    }
    Ok((ran.success, ran.log))
}

/// Runs the converter with the conversion timeout and no standard input: exit code, success, timeout, log tail, duration.
fn run_full(exe: &Path, args: &[&std::ffi::OsStr], dir: &Path) -> Result<Ran, String> {
    let raw = spawn_wait(exe, args, dir, TIMEOUT, None)?;
    let mut log = raw.out;
    log.extend(raw.err);
    Ok(Ran {
        code: raw.status.and_then(|s| s.code()),
        success: raw.status.is_some_and(|s| s.success()),
        timed_out: raw.status.is_none(),
        log: tail(&log),
        ms: raw.ms,
    })
}

/// Runs a program brought by the user (converter, post-processor) and waits for it, killing it past `timeout`,
/// with `stdin` written to its standard input. Returns the exit status, its standard output and its error output.
pub(crate) fn run_for(exe: &Path, args: &[&std::ffi::OsStr], dir: &Path, timeout: Duration, stdin: Option<Vec<u8>>) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    let raw = spawn_wait(exe, args, dir, timeout, stdin)?;
    match raw.status {
        Some(status) => Ok((status.success(), raw.out, raw.err)),
        None => Err(format!("{} interrompu après {} s", exe.file_name().unwrap_or_default().to_string_lossy(), timeout.as_secs())),
    }
}

/// Raw end of a run: exit status (None if killed past the timeout), both outputs and the duration.
struct RawRun {
    status: Option<std::process::ExitStatus>,
    out: Vec<u8>,
    err: Vec<u8>,
    ms: u64,
}

fn spawn_wait(exe: &Path, args: &[&std::ffi::OsStr], dir: &Path, timeout: Duration, stdin: Option<Vec<u8>>) -> Result<RawRun, String> {
    let mut child = Command::new(exe)
        .args(args)
        .current_dir(dir)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{} : {e}", exe.display()))?;
    if let (Some(data), Some(mut pipe)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = pipe.write_all(&data);
        });
    }
    // Read both pipes in threads: a converter that fills one of them must not block.
    let mut out = child.stdout.take().ok_or("stdout")?;
    let mut err = child.stderr.take().ok_or("stderr")?;
    let out_thread = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = out.read_to_end(&mut b);
        b
    });
    let err_thread = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = err.read_to_end(&mut b);
        b
    });
    let started = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    Ok(RawRun {
        status,
        out: out_thread.join().unwrap_or_default(),
        err: err_thread.join().unwrap_or_default(),
        ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

/// Folder of one conversion, removed when dropped.
pub(crate) struct WorkDir(pub(crate) PathBuf);

impl WorkDir {
    pub(crate) fn new() -> std::io::Result<Self> {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("solidus-convert-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn checked_ext(value: Option<&str>, allowed: &[&str]) -> Result<String, String> {
    let ext = value.unwrap_or_default().trim_start_matches('.').to_ascii_lowercase();
    if allowed.contains(&ext.as_str()) {
        Ok(ext)
    } else {
        Err(format!("format refusé : {ext}"))
    }
}

/// What a conversion did, for the message and the details window of the page.
#[derive(Serialize, Debug, Default)]
pub struct Outcome {
    /// The converted file was written (it follows the outcome in the response).
    ok: bool,
    /// Exit code of the converter (cadmpeg: 1 = write refused by its check, 2 = operational error).
    code: Option<i32>,
    timed_out: bool,
    /// Arguments of the command, run in the work folder (file names relative to it).
    args: Vec<String>,
    /// Converter output (end).
    log: String,
    /// Machine-readable report of the conversion (`--report`, JSON), when it wrote one.
    report: Option<String>,
    ms: u64,
}

/// Options of one conversion.
#[derive(Default)]
struct Job<'a> {
    /// Name of the file, used for the input file in the work folder (the converter names it in its messages).
    name: Option<&'a str>,
    /// Format id of the reader, when the extension is read through another format (`VIA_FORMAT`).
    via: Option<&'a str>,
    /// Write the result even when the check of the converter finds errors (`--allow-errors`).
    allow_errors: bool,
}

/// A file name usable in the work folder: the base name, without separators nor control characters, ending in
/// `.<ext>`; otherwise `input.<ext>`.
fn work_name(name: Option<&str>, ext: &str) -> String {
    let base = name.unwrap_or_default().rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).take(120).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    let suffix = format!(".{ext}");
    if clean.len() > suffix.len() && clean.to_ascii_lowercase().ends_with(&suffix) && !clean.starts_with("output.") && !clean.starts_with("report.") {
        clean
    } else {
        format!("input.{ext}")
    }
}

/// Converts `data` (a file of extension `from`) to a file of extension `to`: the outcome (command, exit code,
/// output, report) and the converted file, empty when none was written. The work is done in a temporary folder,
/// removed afterwards, where the command runs with relative file names (shown as is in the details window).
fn convert(exe: &Path, data: &[u8], from: &str, to: &str, job: &Job) -> Result<(Outcome, Vec<u8>), String> {
    let dir = WorkDir::new().map_err(|e| e.to_string())?;
    let input = work_name(job.name, from);
    let output = format!("output.{to}");
    let report = "report.json";
    std::fs::write(dir.0.join(&input), data).map_err(|e| e.to_string())?;
    let mut args: Vec<String> = vec!["convert".into(), input, "-o".into(), output.clone(), "--report".into(), report.into()];
    if let Some(via) = job.via {
        args.extend(["--from".into(), via.into()]);
    }
    if job.allow_errors {
        args.push("--allow-errors".into());
    }
    let os: Vec<&std::ffi::OsStr> = args.iter().map(|a| a.as_ref()).collect();
    let ran = run_full(exe, &os, &dir.0)?;
    let bytes = if ran.success { std::fs::read(dir.0.join(&output)).unwrap_or_default() } else { Vec::new() };
    let report = std::fs::File::open(dir.0.join(report)).ok().and_then(|f| {
        let mut text = String::new();
        f.take(REPORT_LIMIT).read_to_string(&mut text).ok().map(|_| text)
    });
    let mut log = ran.log;
    if ran.timed_out {
        log = format!("{log}\nconversion interrompue après {} s", TIMEOUT.as_secs()).trim().to_string();
    } else if ran.success && bytes.is_empty() {
        log = format!("{log}\nle convertisseur n'a rien écrit").trim().to_string();
    }
    Ok((Outcome { ok: ran.success && !bytes.is_empty(), code: ran.code, timed_out: ran.timed_out, args, log, report, ms: ran.ms }, bytes))
}

/// One row of `cadmpeg formats` (`FORMAT READ WRITE EXTENSIONS`, extensions separated by commas).
#[derive(Serialize, Debug, PartialEq)]
pub struct ConverterFormat {
    id: String,
    read: bool,
    write: bool,
    extensions: Vec<String>,
}

/// An extension as the converter lists it: lowercase letters and digits only, never a path.
fn plain_ext(e: &str) -> Option<String> {
    let e = e.trim().trim_start_matches('.').to_ascii_lowercase();
    (!e.is_empty() && e.len() <= 12 && e.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(e)
}

fn parse_formats(table: &str) -> Vec<ConverterFormat> {
    let mut lines = table.lines();
    if !lines.next().is_some_and(|h| h.split_whitespace().eq(["FORMAT", "READ", "WRITE", "EXTENSIONS"])) {
        return Vec::new();
    }
    lines
        .map_while(|line| {
            let mut cols = line.split_whitespace();
            let (id, read, write) = (cols.next()?, cols.next()?, cols.next()?);
            let rest: String = cols.collect::<Vec<_>>().join(" ");
            let extensions: Vec<String> = rest.split(',').filter_map(plain_ext).collect();
            Some(ConverterFormat { id: id.to_string(), read: read == "yes", write: write == "yes", extensions })
        })
        .filter(|f| !f.extensions.is_empty())
        .collect()
}

/// The formats the installed converter reads and writes (its own table), empty if it does not give one.
fn formats_of(exe: &Path) -> Vec<ConverterFormat> {
    run(exe, &["formats".as_ref()], &std::env::temp_dir()).map(|(ok, log)| if ok { parse_formats(&log) } else { Vec::new() }).unwrap_or_default()
}

/// Extensions the converter reads: its table, or the fallback list.
#[cfg(test)]
fn readable(exe: &Path) -> Vec<String> {
    readable_with_formats(exe).0
}

/// Extensions and format ids the converter reads: its table, or the fallback lists.
fn readable_with_formats(exe: &Path) -> (Vec<String>, Vec<String>) {
    let formats: Vec<ConverterFormat> = formats_of(exe).into_iter().filter(|f| f.read).collect();
    if formats.is_empty() {
        return (FALLBACK_INPUTS.iter().map(|e| e.to_string()).collect(), FALLBACK_FORMATS.iter().map(|e| e.to_string()).collect());
    }
    let ids = formats.iter().map(|f| f.id.clone()).collect();
    (formats.into_iter().flat_map(|f| f.extensions).collect(), ids)
}

/// The input extension, checked against what the converter reads, and the reader to name when the extension is read
/// through another format (`VIA_FORMAT`).
fn checked_input(value: Option<&str>, exts: &[String], formats: &[String]) -> Result<(String, Option<&'static str>), String> {
    let ext = value.unwrap_or_default().trim_start_matches('.').to_ascii_lowercase();
    if exts.contains(&ext) {
        return Ok((ext, None));
    }
    match VIA_FORMAT.iter().find(|(e, f)| *e == ext && formats.iter().any(|id| id == f)) {
        Some((_, via)) => Ok((ext, Some(*via))),
        None => Err(format!("format refusé : {ext}")),
    }
}

#[derive(Serialize)]
pub struct ConverterInfo {
    path: String,
    version: String,
    /// Its formats (`cadmpeg formats`); empty: the interface uses its own list.
    formats: Vec<ConverterFormat>,
}

/// The folder where the user drops the `cadmpeg` binary, shown by the import dialog.
#[tauri::command]
pub fn converter_folder(app: AppHandle) -> Option<String> {
    drop_dir(&app).map(|d| d.to_string_lossy().into_owned())
}

/// Opens that folder in the file manager of the system. The page names no path: the folder is the one above.
#[tauri::command]
pub fn converter_folder_open(app: AppHandle) -> Result<(), String> {
    let dir = drop_dir(&app).ok_or("dossier introuvable")?;
    let opener = if cfg!(target_os = "windows") {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(opener).arg(&dir).spawn().map(|_| ()).map_err(|e| format!("{opener} : {e}"))
}

/// The converter the import and the export will use, and its version; None if there is none.
#[tauri::command]
pub async fn converter_info(app: AppHandle, config: State<'_, Config>) -> Result<Option<ConverterInfo>, String> {
    let Some(exe) = resolve(&config, &drop_dirs(&app)) else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        let dir = std::env::temp_dir();
        let version = run(&exe, &["--version".as_ref()], &dir).map(|(_, log)| log).unwrap_or_default();
        let formats = formats_of(&exe);
        Some(ConverterInfo { path: exe.to_string_lossy().replace('\\', "/"), version, formats })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Percent-decoded header value (file names are sent percent-encoded: headers are ASCII).
fn percent_decoded(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| bytes.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Raw body = the file; headers `x-from` and `x-to` = extensions, `x-name` = file name (percent-encoded, optional),
/// `x-allow-errors: 1` = write even when the check of the converter finds errors. Response: 4 bytes (u32 LE, length
/// of the outcome), the outcome (JSON, `Outcome`), then the converted file (empty if none was written).
#[tauri::command]
pub async fn converter_run(app: AppHandle, request: Request<'_>, config: State<'_, Config>) -> Result<Response, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("contenu binaire attendu".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let to = checked_ext(header("x-to").as_deref(), &OUTPUTS)?;
    let from = header("x-from");
    let name = header("x-name").map(|n| percent_decoded(&n));
    let allow_errors = header("x-allow-errors").as_deref() == Some("1");
    let exe = resolve(&config, &drop_dirs(&app)).ok_or("aucun convertisseur : déposez cadmpeg dans le dossier de cadycam")?;
    let data = data.clone();
    let (outcome, bytes) = tauri::async_runtime::spawn_blocking(move || {
        let (exts, formats) = readable_with_formats(&exe);
        let (from, via) = checked_input(from.as_deref(), &exts, &formats)?;
        convert(&exe, &data, &from, &to, &Job { name: name.as_deref(), via, allow_errors })
    })
    .await
    .map_err(|e| e.to_string())??;
    let meta = serde_json::to_vec(&outcome).map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(4 + meta.len() + bytes.len());
    out.extend_from_slice(&(meta.len() as u32).to_le_bytes());
    out.extend_from_slice(&meta);
    out.extend_from_slice(&bytes);
    Ok(Response::new(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_formats_pass() {
        assert_eq!(checked_ext(Some(".SLDPRT"), &FALLBACK_INPUTS).unwrap(), "sldprt");
        assert!(checked_ext(Some("exe"), &FALLBACK_INPUTS).is_err());
        assert!(checked_ext(Some("../x"), &OUTPUTS).is_err());
        assert!(checked_ext(None, &OUTPUTS).is_err());
    }

    #[test]
    fn a_configured_converter_must_be_an_absolute_existing_file() {
        let mut c = Config::default();
        c.exchange.converter = "cadmpeg".into();
        assert!(resolve(&c, &[]).is_none());
        c.exchange.converter = "/nonexistent/cadmpeg".into();
        assert!(resolve(&c, &[]).is_none());
    }

    #[test]
    fn a_dropped_binary_is_found_in_the_application_folders() {
        let dir = WorkDir::new().unwrap();
        let exe = dir.0.join(executable_name());
        std::fs::write(&exe, b"").unwrap();
        assert_eq!(resolve(&Config::default(), &[PathBuf::from("/nonexistent"), dir.0.clone()]), Some(exe.clone()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_ne!(std::fs::metadata(&exe).unwrap().permissions().mode() & 0o111, 0);
        }
    }

    #[test]
    fn reads_the_format_table_of_the_converter() {
        let table = "FORMAT     READ   WRITE  EXTENSIONS\nf3d        yes    yes    f3d, f3z\ncreo       yes    no     prt\nevil       yes    no     ../x, sh\n\n`cadmpeg dialects [FORMAT]` lists the dialects of each format.\n";
        let f = parse_formats(table);
        assert_eq!(f.len(), 3);
        assert_eq!(f[0], ConverterFormat { id: "f3d".into(), read: true, write: true, extensions: vec!["f3d".into(), "f3z".into()] });
        assert!(!f[1].write);
        // Only plain extensions survive: a path never becomes an accepted format.
        assert_eq!(f[2].extensions, vec!["sh".to_string()]);
        assert!(parse_formats("something else\nf3d yes yes f3d").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn runs_the_converter_and_returns_its_file_and_log() {
        use std::os::unix::fs::PermissionsExt;
        // Stand-in converter: copies its input to the -o path and reports on stderr.
        let dir = WorkDir::new().unwrap();
        let exe = dir.0.join("fake-cadmpeg");
        std::fs::write(
            &exe,
            "#!/bin/sh\nif [ \"$1\" = formats ]; then printf 'FORMAT READ WRITE EXTENSIONS\\nnx yes no prt\\nusd yes yes usd, usdz\\n'; exit 0; fi\n[ \"$1\" = convert ] || exit 2\ncp \"$2\" \"$4\"\necho 'decode report: lossy' >&2\n",
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        // The accepted inputs are those the installed build lists.
        assert_eq!(readable(&exe), ["prt", "usd", "usdz"]);
        let (outcome, bytes) = convert(&exe, b"ISO-10303-21;", "f3d", "step", &Job { name: Some("C:\\pièces\\Bride 2.f3d"), ..Job::default() }).unwrap();
        assert_eq!(bytes, b"ISO-10303-21;");
        assert!(outcome.ok && outcome.code == Some(0));
        assert!(outcome.log.contains("lossy"));
        // The command, as run in the work folder: the file keeps its name, the report is asked for.
        assert_eq!(outcome.args, ["convert", "Bride 2.f3d", "-o", "output.step", "--report", "report.json"]);
        // A failing converter: its exit code and output are in the outcome, no file.
        std::fs::write(&exe, "#!/bin/sh\necho 'unsupported dialect' >&2\nexit 1\n").unwrap();
        // No table (older build, or a failing one): the fixed list.
        assert!(readable(&exe).contains(&"f3d".to_string()));
        let (outcome, bytes) = convert(&exe, b"x", "prt", "step", &Job { allow_errors: true, via: Some("sldprt"), ..Job::default() }).unwrap();
        assert!(!outcome.ok && bytes.is_empty());
        assert_eq!(outcome.code, Some(1));
        assert!(outcome.log.contains("unsupported dialect"));
        assert_eq!(outcome.args[1], "input.prt");
        assert!(outcome.args.ends_with(&["--from".to_string(), "sldprt".to_string(), "--allow-errors".to_string()]));
    }
}

#[cfg(test)]
mod more_tests {
    use super::*;

    #[test]
    fn an_assembly_is_read_through_the_part_reader() {
        let exts = vec!["sldprt".to_string()];
        let ids = vec!["sldprt".to_string()];
        assert_eq!(checked_input(Some("SLDPRT"), &exts, &ids).unwrap(), ("sldprt".into(), None));
        assert_eq!(checked_input(Some("sldasm"), &exts, &ids).unwrap(), ("sldasm".into(), Some("sldprt")));
        // No SolidWorks reader: refused.
        assert!(checked_input(Some("sldasm"), &exts, &["f3d".to_string()]).is_err());
        assert!(checked_input(Some("exe"), &exts, &ids).is_err());
    }

    #[test]
    fn work_names_stay_in_the_work_folder() {
        assert_eq!(work_name(Some("../../etc/Bride.SLDPRT"), "sldprt"), "Bride.SLDPRT");
        assert_eq!(work_name(Some("C:\\x\\Socle <v2>.sldasm"), "sldasm"), "Socle v2.sldasm");
        assert_eq!(work_name(Some("..sldprt"), "sldprt"), "input.sldprt");
        assert_eq!(work_name(Some("output.step"), "step"), "input.step");
        assert_eq!(work_name(Some("piece.f3d"), "sldprt"), "input.sldprt");
        assert_eq!(work_name(None, "par"), "input.par");
        assert_eq!(percent_decoded("Pi%C3%A8ce%201.sldprt"), "Pièce 1.sldprt");
    }
}
