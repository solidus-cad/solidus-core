// No console in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod convert;
mod dnc;
mod files;
mod forge;
mod git;
mod helpers;
mod kernel;
mod links;
mod migrate;
mod oauth;
mod post;
mod slicers;
mod ssh;
mod store;
mod thumbnail;
mod windows;

// Official builds: updates and device key (account module, private repository cloned into ext/account).
#[cfg(feature = "official")]
#[path = "../../../../ext/account/desktop/device.rs"]
mod device;
#[cfg(feature = "official")]
#[path = "../../../../ext/account/desktop/updates.rs"]
mod updates;

use tauri::{Manager, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

fn main() {
    // File manager thumbnails (linux/solidus.thumbnailer): extraction only, no window.
    #[cfg(target_os = "linux")]
    if let Some(code) = thumbnail::cli() {
        std::process::exit(code);
    }
    // Microsoft Store edition without the WebView2 runtime (Windows 10): message with its download page, then quit.
    store::check_webview2();
    // Documents given on the command line (double-click in the file manager).
    let cwd = std::env::current_dir().unwrap_or_default();
    let open = files::documents_in(std::env::args().skip(1), &cwd);
    let builder = tauri::Builder::default()
        // Registered first: a second launch (another double-click) hands its documents to the running instance
        // and exits before creating anything.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            windows::forward(app, files::documents_in(argv.into_iter().skip(1), std::path::Path::new(&cwd)));
        }))
        .plugin(tauri_plugin_dialog::init())
        // Position and size only: the frame follows `[ui] title_bar`, not the previous session.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::DECORATIONS)
                .build(),
        )
        // Windows 11: hovering the maximize button of the integrated title bar shows the Snap Layouts.
        .plugin(tauri_plugin_snap_layout::init().button_id("titlebar-maximize").build())
        .manage(kernel::Kernel::default())
        .manage(helpers::Helpers::default())
        .manage(windows::CloseGuard::default());
    #[cfg(not(feature = "official"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        kernel::kernel_exchange,
        kernel::kernel_stop,
        helpers::helper_exchange,
        helpers::helper_stop,
        files::fs_read,
        files::fs_write,
        files::fs_exists,
        files::fs_pick_open,
        files::fs_pick_save,
        files::fs_pick_dir,
        files::fs_projects_dir,
        git::git_run,
        git::git_clone,
        files::fs_remove,
        git::git_version,
        ssh::ssh_status,
        ssh::ssh_create_key,
        ssh::ssh_test,
        ssh::ssh_use_key,
        convert::converter_info,
        convert::converter_folder,
        convert::converter_folder_open,
        convert::converter_run,
        post::post_programs,
        post::post_register,
        post::post_remove,
        post::post_run,
        slicers::slicer_list,
        slicers::slicer_open,
        dnc::dnc_destinations,
        dnc::dnc_save,
        dnc::dnc_remove,
        dnc::dnc_set_password,
        dnc::dnc_has_password,
        dnc::dnc_forget_password,
        forge::forge_token_set,
        forge::forge_token_get,
        forge::forge_token_forget,
        dnc::dnc_send,
        dnc::dnc_serial_ports,
        dnc::dnc_progress,
        dnc::dnc_cancel,
        windows::window_new,
        windows::window_guard_close,
        windows::window_close_now,
        links::open_external,
        oauth::oauth_loopback,
    ]);
    // Updater of the official builds; the Microsoft Store edition is updated by the Store (store.rs, config.rs).
    #[cfg(feature = "official")]
    let builder = if store::active() { builder } else { builder.plugin(tauri_plugin_updater::Builder::new().build()) };
    #[cfg(feature = "official")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        kernel::kernel_exchange,
        kernel::kernel_stop,
        helpers::helper_exchange,
        helpers::helper_stop,
        files::fs_read,
        files::fs_write,
        files::fs_exists,
        files::fs_pick_open,
        files::fs_pick_save,
        files::fs_pick_dir,
        files::fs_projects_dir,
        git::git_run,
        git::git_clone,
        files::fs_remove,
        git::git_version,
        ssh::ssh_status,
        ssh::ssh_create_key,
        ssh::ssh_test,
        ssh::ssh_use_key,
        convert::converter_info,
        convert::converter_folder,
        convert::converter_folder_open,
        convert::converter_run,
        post::post_programs,
        post::post_register,
        post::post_remove,
        post::post_run,
        slicers::slicer_list,
        slicers::slicer_open,
        dnc::dnc_destinations,
        dnc::dnc_save,
        dnc::dnc_remove,
        dnc::dnc_set_password,
        dnc::dnc_has_password,
        dnc::dnc_forget_password,
        forge::forge_token_set,
        forge::forge_token_get,
        forge::forge_token_forget,
        dnc::dnc_send,
        dnc::dnc_serial_ports,
        dnc::dnc_progress,
        dnc::dnc_cancel,
        windows::window_new,
        windows::window_guard_close,
        windows::window_close_now,
        links::open_external,
        oauth::oauth_loopback,
        updates::check_updates,
        updates::pending_update,
        device::device_key,
        device::device_sign,
    ]);
    builder
        .on_window_event(|window, event| match event {
            // Modified documents: the interface asks about them first, then closes the window itself (windows.rs).
            WindowEvent::CloseRequested { api, .. } => {
                if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                    if window.app_handle().state::<windows::CloseGuard>().hold(&w) {
                        api.prevent_close();
                    }
                }
            }
            // A closed window no longer needs its kernel.
            WindowEvent::Destroyed => {
                window.app_handle().state::<kernel::Kernel>().release(window.label());
                window.app_handle().state::<helpers::Helpers>().release(window.label());
            }
            _ => {}
        })
        .setup(move |app| {
            // Folders of former identifiers: NSIS and Linux installations only (none before the Store edition).
            if !store::active() {
                migrate::former_identifier(app.handle());
            }
            let loaded = config::load(app.handle());
            let version = app.package_info().version.to_string();
            // Injected before any page script: the interface reads its settings synchronously.
            app.manage(windows::InitScript {
                script: format!("window.__CAD_CONFIG__ = {};", loaded.config.frontend(&version)),
                integrated_title_bar: loaded.config.ui.integrated_title_bar(),
            });
            windows::open_main(app.handle(), &open)?;
            if let Some(error) = loaded.error {
                app.dialog().message(error).title("cadycam — cad.config.toml").kind(MessageDialogKind::Warning).show(|_| {});
            }
            app.manage(loaded.config);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("cadycam failed to start");
}
