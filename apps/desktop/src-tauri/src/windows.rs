//! Application windows: the main window, and additional windows opened by Window › New window (one per screen,
//! for example a part on one and the assembly or drawing that uses it on the other).
//! Each window has its own documents and its own kernel process (kernel.rs); they share only the files on disk,
//! and the interface reloads its references when another window saves them (apps/web/src/docfiles/sync.ts).
//! Position, size and screen of each window are restored from one session to the next (window-state plugin,
//! keyed by window label: the first additional window of a session reopens where the previous one was).

use std::collections::HashSet;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Script injected before any page script in every window (`window.__CAD_CONFIG__`), and title bar choice
/// (`[ui] title_bar` of cad.config.toml).
pub struct InitScript {
    pub script: String,
    pub integrated_title_bar: bool,
}

/// Number of the next additional window (`w-2`, `w-3`…).
static NEXT: AtomicU32 = AtomicU32::new(2);

fn build(app: &AppHandle, label: &str, open: &[String]) -> tauri::Result<WebviewWindow> {
    // `__CAD_WINDOW__`: the interface keeps the autosave for the main window (apps/web/src/desktop.ts).
    let init = app.state::<InitScript>();
    let mut script = format!("{}\nwindow.__CAD_WINDOW__ = {label:?};", init.script);
    // Documents to open once the interface is ready (double-click in the file manager, apps/web/src/docfiles/launch.ts).
    if !open.is_empty() {
        script.push_str(&format!("\nwindow.__CAD_OPEN__ = {};", serde_json::to_string(open).unwrap_or_else(|_| "[]".into())));
    }
    // Integrated title bar: the menu bar of the interface takes the place of the system one
    // (apps/web/src/components/TitleBar.tsx). `__CAD_TITLEBAR__` tells it which window buttons to draw.
    if init.integrated_title_bar {
        script.push_str(&format!("\nwindow.__CAD_TITLEBAR__ = {:?};", std::env::consts::OS));
    }
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        // Product name (productName of tauri.conf.json, which the release script of the official builds may set).
        .title(&app.package_info().name)
        .inner_size(1440.0, 900.0)
        .min_inner_size(960.0, 600.0)
        .maximized(label == "main")
        .initialization_script(&script)
        // HTML5 drag and drop in the page (opening files, tree view, etc.).
        .disable_drag_drop_handler()
        // The window never leaves the application: on a remote page every command would be refused by the ACL
        // (no native kernel, no file dialogs). Web pages go to the default browser.
        .on_navigation(|url| {
            if is_app_url(url) {
                return true;
            }
            if url.scheme() == "https" {
                let _ = crate::links::open_external(url.to_string());
            }
            false
        });
    // macOS: the traffic lights stay native, over the page. Windows, Linux: no system frame, the interface draws
    // the window buttons (Windows 11 Snap Layouts kept by the snap-layout plugin, see main.rs).
    #[cfg(target_os = "macos")]
    let builder = if init.integrated_title_bar {
        builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true)
    } else {
        builder
    };
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(!init.integrated_title_bar);
    builder.build()
}

/// Pages of the application: `tauri://localhost` (Linux, macOS), `http(s)://tauri.localhost` (Windows),
/// the Vite server in development, and blank documents.
fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "data" | "blob" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("");
            host == "tauri.localhost" || (cfg!(debug_assertions) && (host == "localhost" || host == "127.0.0.1"))
        }
        _ => false,
    }
}

pub fn open_main(app: &AppHandle, open: &[String]) -> tauri::Result<WebviewWindow> {
    build(app, "main", open)
}

/// Second launch of the application (single-instance plugin, main.rs), typically a double-click on a document while
/// Solidus is already running: the documents open in the window last used, which comes to the front.
pub fn forward(app: &AppHandle, open: Vec<String>) {
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next());
    let Some(window) = target else {
        let _ = build(app, "main", &open);
        return;
    };
    if !open.is_empty() {
        let list = serde_json::to_string(&open).unwrap_or_else(|_| "[]".into());
        let _ = window.eval(format!("window.__cadOpenFiles ? window.__cadOpenFiles({list}) : (window.__CAD_OPEN__ = (window.__CAD_OPEN__ || []).concat({list}));"));
    }
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Opens an additional window (Window › New window).
#[tauri::command]
pub async fn window_new(app: AppHandle) -> Result<(), String> {
    let label = format!("w-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let window = build(&app, &label, &[]).map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    Ok(())
}

/// Windows whose interface holds modified documents (`window_guard_close`): their close request (title bar,
/// Alt+F4, taskbar, Dock) is held and handed to the interface, which asks about each document (apps/web/src/App.tsx).
#[derive(Default)]
pub struct CloseGuard(Mutex<HashSet<String>>);

impl CloseGuard {
    /// A close request for this window: true = held, the interface asks first.
    pub fn hold(&self, window: &WebviewWindow) -> bool {
        if !self.0.lock().map(|g| g.contains(window.label())).unwrap_or(false) {
            return false;
        }
        let _ = window.eval("window.__cadCloseRequested && window.__cadCloseRequested();");
        true
    }
}

/// The interface reports whether the window holds modified documents.
#[tauri::command]
pub fn window_guard_close(window: WebviewWindow, guard: tauri::State<'_, CloseGuard>, on: bool) {
    if let Ok(mut g) = guard.0.lock() {
        if on {
            g.insert(window.label().to_string());
        } else {
            g.remove(window.label());
        }
    }
}

/// The user has answered about each modified document: the window closes without asking again.
#[tauri::command]
pub fn window_close_now(window: WebviewWindow, guard: tauri::State<'_, CloseGuard>) -> Result<(), String> {
    if let Ok(mut g) = guard.0.lock() {
        g.remove(window.label());
    }
    window.destroy().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(u: &str) -> bool {
        is_app_url(&Url::parse(u).unwrap())
    }

    #[test]
    fn stays_in_the_application() {
        assert!(app("tauri://localhost/"));
        assert!(app("http://tauri.localhost/index.html#access_token=x"));
        assert!(app("https://tauri.localhost/"));
        assert!(app("about:blank"));
        assert!(!app("https://app.solidus-cad.com/"));
        assert!(!app("https://auth.solidus-cad.com/authorize?provider=google"));
        assert!(!app("http://tauri.localhost.example.com/"));
        assert!(!app("file:///etc/passwd"));
    }
}
