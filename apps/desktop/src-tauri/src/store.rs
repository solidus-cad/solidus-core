//! Microsoft Store edition (MSIX package, see docs/STORE.md and tools/desktop/store/).
//!
//! The same executable runs installed by the NSIS installer or from an MSIX package. In a package (package identity,
//! `GetCurrentPackageFullName`) or when built with the `store` feature:
//! - the Store updates the application: the built-in updater is not registered and its interface stays hidden
//!   (`managedBy: "msstore"`, config.rs);
//! - the installation folder (C:\Program Files\WindowsApps\…) is read-only: `cad.config.toml` lives in the settings
//!   folder of the application (config.rs) and the dropped converter too (convert.rs);
//! - the folders of former application identifiers are not migrated (migrate.rs, NSIS installations only);
//! - the WebView2 runtime cannot be installed by the package (no bootstrapper as in NSIS): on a Windows 10 without it,
//!   a message gives its download page before quitting (`check_webview2`).

/// Store edition: built with the `store` feature, or running from an MSIX package.
pub fn active() -> bool {
    cfg!(feature = "store") || packaged()
}

/// Running with a package identity (MSIX). Always false outside Windows.
#[cfg(windows)]
pub fn packaged() -> bool {
    use std::sync::OnceLock;
    static PACKAGED: OnceLock<bool> = OnceLock::new();
    *PACKAGED.get_or_init(|| {
        let mut len: u32 = 0;
        // SAFETY: length query only (null buffer, length 0), documented use of GetCurrentPackageFullName.
        let rc = unsafe { ffi::GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
        has_identity(rc)
    })
}

#[cfg(not(windows))]
pub fn packaged() -> bool {
    false
}

/// `GetCurrentPackageFullName` result: ERROR_INSUFFICIENT_BUFFER (or success) with a package identity,
/// APPMODEL_ERROR_NO_PACKAGE without.
#[cfg_attr(not(windows), allow(dead_code))]
fn has_identity(rc: i32) -> bool {
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    rc == ERROR_INSUFFICIENT_BUFFER || rc == ERROR_SUCCESS
}

/// WebView2 runtime version registered as Microsoft documents it (Evergreen runtime, per machine or per user):
/// `pv` of the EdgeUpdate client {F3017226-…}, absent, empty or "0.0.0.0" when not installed.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn webview2_version_valid(pv: Option<&str>) -> bool {
    matches!(pv.map(str::trim), Some(v) if !v.is_empty() && v != "0.0.0.0")
}

/// Download page of the WebView2 runtime (Evergreen bootstrapper or standalone installer).
#[cfg_attr(not(windows), allow(dead_code))]
pub const WEBVIEW2_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

/// Store edition on Windows: quits with a message when the WebView2 runtime is missing (Windows 10 without Edge
/// WebView2; Windows 11 always has it). The NSIS installer installs it instead. Returns normally otherwise.
#[cfg(windows)]
pub fn check_webview2() {
    if !active() {
        return;
    }
    const CLIENT: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let keys = [
        (ffi::HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\WOW6432Node\{CLIENT}")),
        (ffi::HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\{CLIENT}")),
        (ffi::HKEY_CURRENT_USER, format!(r"Software\{CLIENT}")),
    ];
    if keys.iter().any(|(root, key)| webview2_version_valid(ffi::reg_string(*root, key, "pv").as_deref())) {
        return;
    }
    let text = format!(
        "cadycam a besoin du runtime Microsoft Edge WebView2, absent de cet ordinateur.\n\
         Installez-le depuis la page de Microsoft, puis relancez cadycam :\n{WEBVIEW2_URL}\n\n\
         cadycam needs the Microsoft Edge WebView2 runtime, which is not installed on this computer.\n\
         Install it from Microsoft's page, then start cadycam again:\n{WEBVIEW2_URL}\n\n\
         Ouvrir la page de téléchargement ? / Open the download page?"
    );
    if ffi::ask_yes_no("cadycam — WebView2", &text) {
        ffi::open_url(WEBVIEW2_URL);
    }
    std::process::exit(1);
}

#[cfg(not(windows))]
pub fn check_webview2() {}

#[cfg(windows)]
mod ffi {
    use std::ffi::c_void;

    pub const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    pub const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as i32 as isize;
    const RRF_RT_REG_SZ: u32 = 0x0000_0002;
    const MB_YESNO: u32 = 0x0000_0004;
    const MB_ICONWARNING: u32 = 0x0000_0030;
    const IDYES: i32 = 6;
    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetCurrentPackageFullName(len: *mut u32, name: *mut u16) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(hkey: isize, subkey: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(hwnd: isize, op: *const u16, file: *const u16, params: *const u16, dir: *const u16, show: i32) -> isize;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// REG_SZ value, None if the key or the value is missing.
    pub fn reg_string(root: isize, key: &str, value: &str) -> Option<String> {
        let (key, value) = (wide(key), wide(value));
        let mut buf = vec![0u16; 128];
        let mut size = (buf.len() * 2) as u32;
        // SAFETY: buffer and size consistent; RegGetValueW writes at most `size` bytes, NUL-terminated (RRF_RT_REG_SZ).
        let rc = unsafe { RegGetValueW(root, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size) };
        if rc != 0 {
            return None;
        }
        let len = (size as usize / 2).min(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]);
        Some(s.trim_end_matches('\0').to_string())
    }

    pub fn ask_yes_no(caption: &str, text: &str) -> bool {
        let (caption, text) = (wide(caption), wide(text));
        // SAFETY: NUL-terminated UTF-16 strings, no owner window.
        unsafe { MessageBoxW(0, text.as_ptr(), caption.as_ptr(), MB_YESNO | MB_ICONWARNING) == IDYES }
    }

    pub fn open_url(url: &str) {
        let (op, url) = (wide("open"), wide(url));
        // SAFETY: NUL-terminated UTF-16 strings; the result (instance handle > 32 on success) is not needed.
        unsafe { ShellExecuteW(0, op.as_ptr(), url.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_identity_from_return_code() {
        assert!(has_identity(122)); // ERROR_INSUFFICIENT_BUFFER: packaged, buffer too small
        assert!(has_identity(0));
        assert!(!has_identity(15700)); // APPMODEL_ERROR_NO_PACKAGE
        assert!(!has_identity(87));
    }

    #[test]
    fn webview2_version() {
        assert!(webview2_version_valid(Some("131.0.2903.70")));
        assert!(!webview2_version_valid(Some("0.0.0.0")));
        assert!(!webview2_version_valid(Some("  ")));
        assert!(!webview2_version_valid(None));
    }

    #[test]
    fn store_feature_forces_the_store_edition() {
        if cfg!(feature = "store") {
            assert!(active());
        } else if !cfg!(windows) {
            assert!(!active());
        }
    }
}
