fn main() {
    // Update manifest of the edition (src/config.rs, official builds), set by the release script.
    println!("cargo:rerun-if-env-changed=CAD_UPDATE_ENDPOINT");
    println!("cargo:rerun-if-env-changed=CAD_LIBRARY_URL");
    println!("cargo:rerun-if-env-changed=CAD_AUTH_URL");
    // Resource folder of the module helpers (helpers.mjs, run before the installers): present even without them.
    let helpers = std::path::Path::new("binaries/helpers");
    if !helpers.join("README.txt").exists() {
        let _ = std::fs::create_dir_all(helpers);
        let _ = std::fs::write(helpers.join("README.txt"), "Native helper programs of the modules (see apps/desktop/helpers.mjs).\n");
    }
    tauri_build::build()
}
