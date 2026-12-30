# Microsoft Store edition (MSIX)

The desktop application is also published in the Microsoft Store as an **unsigned MSIX package** (Windows 10 1809+,
x64): the Store signs it after certification. The NSIS installer (`*-setup.exe`) stays the edition of the website.

## What changes in the Store edition
The same sources, built with the Cargo feature `store` (`apps/desktop/src-tauri/src/store.rs`). A package identity at
run time (`GetCurrentPackageFullName`) has the same effect, whatever the build.

| | NSIS installer | Store package |
|---|---|---|
| Updates | built-in updater (`latest.json`, signed) | by the Store; updater plugin not registered, Help menu shows « Mises à jour par le Microsoft Store » / “Updates through the Microsoft Store” (`managedBy: "msstore"`), no status-bar check |
| `cad.config.toml` | installation folder, created by `windows/hooks.nsh` | `%APPDATA%\com.solidus-cad.solidus\cad.config.toml`, created at first start from `cad.config.default.toml` of the package (`config.rs`) |
| Dropped `cadmpeg` converter | installation folder | settings folder (`convert.rs`) |
| Former identifiers (`fr.coposoftware.*`) | migrated | not migrated (no former Store installation) |
| WebView2 | installed by the bootstrapper | not installable by an MSIX: on Windows 10 without it, a message gives <https://developer.microsoft.com/microsoft-edge/webview2/> and the application quits (Windows 11 always has it) |
| `.vpart` `.vasm` `.vdrw`, `cadycam://` | registry (`hooks.nsh`), ProgIDs `Solidus.Part`… | manifest (`uap:FileTypeAssociation`, `uap3:Protocol`); Windows makes its own ProgIDs, same open action (`cad-desktop.exe "<file>"`) |
| Explorer thumbnails | COM server in HKCU | `com:SurrogateServer` + `desktop2:ThumbnailHandler`, same DLL and CLSID |
| Device key, licences, Credential Manager | unchanged | unchanged (keys created by the system key service, outside the package) |

MSIX file-system virtualisation: what a packaged application writes under `%APPDATA%` / `%LOCALAPPDATA%` goes to
`%LOCALAPPDATA%\Packages\<package family>\LocalCache\…` and is removed with the application. To edit
`cad.config.toml` by hand, open that folder (or Settings › Apps › cadycam › Advanced options › Reset to start again).

## Files
- `tools/desktop/store.mjs`: `layout` (package folder from a `tauri build --no-bundle` output), `manifest`, `pack` (makemsix).
- `tools/desktop/store/manifest.mjs`: `AppxManifest.xml` (identity, version `YEAR.N.P` → `YEAR.N.P.0`, file types, protocol, thumbnails).
- `tools/desktop/store/assets.mjs`: logos drawn from `apps/desktop/icon.svg` at build time (not committed).
- `tools/desktop/store/install-tools.sh`: makemsix (built from github.com/microsoft/msix-packaging), rsvg-convert, osslsigncode, openssl.
- `tools/desktop/store/store.test.mjs`: `node --test tools/desktop/store/store.test.mjs`. Rust: `cargo test` in `apps/desktop/src-tauri` (store.rs, config.rs).
- Official builds: `node tools/desktop/release.mjs store` (account module) = build with the features `official,store` + `layout`.

### Visual assets and resources.pri
By default the package has **no `resources.pri`**: Windows then reads the unqualified files named in the manifest
(`Assets\Square44x44Logo.png`…), drawn at the scale-200 size. makepri only exists in the Windows SDK. If the Store or
the Windows App Certification Kit asks for it (or for sharp icons at every scale and unplated taskbar icons):
```powershell
node tools/desktop/store.mjs layout --pri ...      # qualified variants scale-100/200/400, targetsize-16…256, altform-unplated
cd <layout>
makepri createconfig /cf priconfig.xml /dq fr-FR_en-US /pv 10.0.0 /o
makepri new /pr . /cf priconfig.xml /mn AppxManifest.xml /of resources.pri /o
del priconfig.xml
makeappx pack /d . /p ..\cadycam_2026.3.2.0_x64.msix /o
```

### Thumbnail handler
`com:Extension` (`windows.comServer`, `SurrogateServer`, `ThreadingModel="STA"`) and `desktop2:ThumbnailHandler` in the
`.vpart` / `.vasm` associations follow Microsoft's “Integrate packaged desktop apps with File Explorer” page. If
makemsix (schema validation) or the certification kit refuses them, build without: `--no-thumbnails`
(`THUMBNAILS=0` in the build script); documents then show the file icon.

## Steps
1. **Partner Center account** (<https://partner.microsoft.com/dashboard>, “Apps and games”): company account
   (the vendor entity), identity verification.
2. **Reserve the name** « cadycam » (Apps and games › New product › MSIX or PWA app).
3. **Copy the identity** from Product management › Product identity into the build configuration (official builds:
   `cad-infra/store/partner-center.env`):
   `Package/Identity/Name` → `STORE_IDENTITY_NAME`, `Package/Identity/Publisher` → `STORE_PUBLISHER` (`CN=…`),
   `Package/Properties/PublisherDisplayName` → `STORE_PUBLISHER_DISPLAY`. With the placeholders the package only
   installs locally (test signature).
4. **Build** (Linux, build container): `REF=<sha> bash builds/build-v32-store.sh` → `cadycam_2026.3.2.0_x64.msix`.
   Each new 3.2 commit: run it again with the new REF (the version stays 2026.3.2.0 until the version changes; the Store
   requires a higher version for each submission: next release, or raise the third part).
5. **Check on Windows**: install the test package (below), open a part, an assembly, a drawing; double-click a
   `.vpart`; `cadycam://` link from the website; thumbnails in Explorer; sign-in, licence, device key; Help menu shows
   the Store note. Then the **Windows App Certification Kit** (Windows SDK): `appcert.exe test -appxpackagepath
   cadycam_2026.3.2.0_x64.msix -reportoutputpath report.xml`, or the “Windows App Cert Kit” application.
6. **Submission** (Partner Center › cadycam › Start your submission):
   - Pricing and availability: free; markets; the application sells its own licences (non-game app: own payment
     system allowed, Store commerce not required).
   - Properties: category Productivity (sub-category: none) or Developer tools; privacy policy URL
     `https://cadycam.com/privacy` (check the exact page of the site); support contact; system requirements
     (x64, 8 GB RAM recommended, DirectX 11 / OpenGL graphics).
   - Age ratings: IARC questionnaire (no violence, user-generated content: community models → answer “yes” to
     sharing content between users if the library is enabled).
   - Packages: upload the unsigned `.msix`.
   - Store listings fr-FR and en-US: description, “what's new”, at least one screenshot 1366×768 or larger (up to 10),
     logos are taken from the package; search terms (CAD, CAO, CAM, FAO, 3D).
   - Restricted capability `runFullTrust`: justify it (“Desktop application packaged with MSIX: native CAD kernel
     processes, file system access”).
   - Notes for certification: test account (premium) and that the kernel is a separate process `cad-kernel.exe`.

## Test package (sideloading)
`SIGN_TEST=1` also writes `cadycam_<version>_x64-test-signed.msix` and `cadycam-store-test.cer`, signed with a
self-signed certificate whose subject is the `Publisher` of the manifest. On the test PC, PowerShell as administrator:
```powershell
certutil -addstore TrustedPeople cadycam-store-test.cer
Add-AppxPackage .\cadycam_2026.3.2.0_x64-test-signed.msix
# remove: Get-AppxPackage *cadycam* | Remove-AppxPackage ; certutil -delstore TrustedPeople <certificate serial>
```
Windows 10: Settings › Update & Security › For developers › “Sideload apps” must be allowed (default since 2004).
The test certificate is never sent to the Store.

## Known limits
- One version per submission: the Store refuses a package whose version is not higher than the published one.
- No automatic WebView2 on Windows 10 (message and link instead).
- Settings of an NSIS installation already in `%APPDATA%\com.solidus-cad.solidus` are expected to be read by the Store
  edition (reads go through to existing files), but its own changes stay in its private copy: to check on Windows 10
  and 11 when both editions are installed.
- Associations: when both editions are installed, Windows asks which one opens `.vpart` files.
- The NSIS uninstaller does not remove the Store edition and vice versa.
- Translations of the Help menu note: French and English only for now (other languages fall back to English).
