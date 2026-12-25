//! Native helper programs of the modules (e.g. `topopt-native`, the multi-core solver of the topology optimisation):
//! separate processes driven by frames over stdin / stdout, like the CAD kernel (`kernel.rs`), one per window and
//! helper name, started on the first request.
//!
//! `helper_exchange`: raw body = request payload, header `x-helper` = program name ([a-z0-9-], at most 40 characters);
//! sends [u32 length][payload] (little-endian) and returns the payload of the next frame. A helper that stops is
//! started again on the next request; `helper_stop` ends it (the way to cancel a long computation).
//!
//! Location of `<name>`: `CAD_HELPER_<NAME>` (upper case, `-` → `_`), then the `helpers/` resource folder (installed:
//! built by apps/desktop/helpers.mjs for the modules of the build), next to the executable, then
//! `ext/*/kernel/target/release/` of the source tree (development).

use std::collections::HashMap;
use std::io::{BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, WebviewWindow};

struct Process {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A helper of a window: its process (locked during an exchange) and its process id (to stop it meanwhile).
#[derive(Default)]
struct Slot {
    process: Mutex<Option<Process>>,
    pid: AtomicU32,
}

impl Slot {
    /// Stops the process now, even during an exchange (which then fails).
    fn kill(&self) {
        match self.process.try_lock() {
            Ok(mut guard) => *guard = None,
            Err(_) => kill_pid(self.pid.load(Ordering::SeqCst)),
        }
    }
}

#[derive(Default)]
pub struct Helpers {
    /// Key: window label + "|" + helper name.
    processes: Mutex<HashMap<String, Arc<Slot>>>,
}

fn valid(name: &str) -> bool {
    !name.is_empty() && name.len() <= 40 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn locate(name: &str, resources: Option<PathBuf>) -> Option<PathBuf> {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    if let Ok(path) = std::env::var(format!("CAD_HELPER_{}", name.to_ascii_uppercase().replace('-', "_"))) {
        return Some(PathBuf::from(path));
    }
    let installed = [resources.map(|r| r.join("helpers")), std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.to_path_buf()))];
    if let Some(path) = installed.into_iter().flatten().map(|d| d.join(&exe)).find(|p| p.exists()) {
        return Some(path);
    }
    let ext = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../ext");
    std::fs::read_dir(ext).ok()?.flatten().map(|m| m.path().join("kernel/target/release").join(&exe)).find(|p| p.exists())
}

impl Helpers {
    fn start(name: &str, resources: Option<PathBuf>) -> Result<Process, String> {
        let path = locate(name, resources).ok_or_else(|| format!("programme d'aide introuvable : {name}"))?;
        let mut cmd = Command::new(&path);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| format!("cannot start {} : {e}", path.display()))?;
        let stdin = child.stdin.take().ok_or("helper: stdin unavailable")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("helper: stdout unavailable")?);
        Ok(Process { child, stdin, stdout })
    }

    fn slot(&self, key: &str) -> Result<Arc<Slot>, String> {
        let mut processes = self.processes.lock().map_err(|_| "helper: poisoned lock".to_string())?;
        Ok(processes.entry(key.to_string()).or_default().clone())
    }

    fn exchange(&self, key: &str, name: &str, resources: Option<PathBuf>, frame: &[u8]) -> Result<Vec<u8>, String> {
        let slot = self.slot(key)?;
        let mut guard = slot.process.lock().map_err(|_| "helper: poisoned lock".to_string())?;
        if guard.is_none() {
            let process = Self::start(name, resources)?;
            slot.pid.store(process.child.id(), Ordering::SeqCst);
            *guard = Some(process);
        }
        let process = guard.as_mut().expect("process started");
        let result = (|| -> std::io::Result<Vec<u8>> {
            let len = u32::try_from(frame.len()).map_err(|_| std::io::Error::other("frame too long"))?;
            process.stdin.write_all(&len.to_le_bytes())?;
            process.stdin.write_all(frame)?;
            process.stdin.flush()?;
            let mut len = [0u8; 4];
            process.stdout.read_exact(&mut len)?;
            let mut data = vec![0u8; u32::from_le_bytes(len) as usize];
            process.stdout.read_exact(&mut data)?;
            Ok(data)
        })();
        result.map_err(|e| {
            *guard = None;
            format!("le programme d'aide {name} s'est arrêté ({e})")
        })
    }

    /// Stops a helper at once (an exchange in progress fails).
    fn stop(&self, key: &str) {
        if let Some(slot) = self.processes.lock().ok().and_then(|mut p| p.remove(key)) {
            slot.kill();
        }
    }

    /// Window closed: its helpers are stopped.
    pub fn release(&self, window: &str) {
        let prefix = format!("{window}|");
        let Ok(mut p) = self.processes.lock() else { return };
        let keys: Vec<String> = p.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
        for k in keys {
            if let Some(slot) = p.remove(&k) {
                slot.kill();
            }
        }
    }
}

fn kill_pid(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill").arg("-9").arg(pid.to_string()).status();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).creation_flags(0x0800_0000).status();
    }
}

fn helper_key(window: &WebviewWindow, name: &str) -> String {
    format!("{}|{name}", window.label())
}

/// Exchanges a frame with a helper program (raw body; header `x-helper`).
#[tauri::command]
pub async fn helper_exchange(app: AppHandle, window: WebviewWindow, request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("contenu binaire attendu".into());
    };
    let name = request.headers().get("x-helper").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if !valid(&name) {
        return Err(format!("nom de programme d'aide invalide : {name}"));
    }
    let key = helper_key(&window, &name);
    let data = data.clone();
    let resources = app.path().resource_dir().ok();
    tauri::async_runtime::spawn_blocking(move || app.state::<Helpers>().exchange(&key, &name, resources, &data).map(Response::new))
        .await
        .map_err(|e| e.to_string())?
}

/// Stops a helper of the window (cancels its computation); started again by its next request.
#[tauri::command]
pub async fn helper_stop(app: AppHandle, window: WebviewWindow, name: String) -> Result<(), String> {
    if !valid(&name) {
        return Err(format!("nom de programme d'aide invalide : {name}"));
    }
    let key = helper_key(&window, &name);
    tauri::async_runtime::spawn_blocking(move || app.state::<Helpers>().stop(&key)).await.map_err(|e| e.to_string())
}
