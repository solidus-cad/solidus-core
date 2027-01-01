import { render } from "solid-js/web";
import { App } from "./App.tsx";
import { initTheme } from "./theme.ts";
import "./styles.css";
import { installBugReporting } from "./bugreport/bugreport.ts";
import { installInstrumentation } from "./instrument.ts";
import { activateExtensions, emitStart } from "./extensions.ts";
import { runStartup } from "./host.ts";
import { restorePlugins } from "./plugins/settings.ts";
import { endSplash, startSplash } from "./splash.ts";
import { openExampleFromUrl } from "./docfiles/examples.ts";
import { openModelFromUrl } from "./docfiles/community.ts";
import { openProjectFromUrl } from "./docfiles/project-link.ts";
import { installLaunchFiles } from "./docfiles/launch.ts";
import { openShare, openShareFromUrl } from "./share/receive.ts";
import { installRecovery } from "./docfiles/recoverySession.ts";
import { installAutosave } from "./docfiles/autosaveSession.ts";
import { registerInterfaceAiTools } from "./interfacesAi.ts";
import { registerCollab } from "./assembly/collab.ts";
import { inCapacitor, viewerMode } from "./viewer/mode.ts";
import { ViewerApp } from "./viewer/ViewerApp.tsx";
import { startPwa } from "./viewer/pwa.ts";
import { watchMemoryFailures } from "./viewer/memoryPrompt.ts";
import { startMobileLinks } from "./viewer/deepLink.ts";
import { isDesktop } from "./desktop.ts";

// Viewer mode: installable page (manifest, service worker on viewer.cadycam.com), out-of-memory messages.
if (viewerMode()) {
  startPwa({ capacitor: inCapacitor(), desktop: isDesktop });
  watchMemoryFailures();
}
// Splash screen (animated logo from the HTML): server gold sponsors, removed once the application is ready.
startSplash();
// Captures and bug log hooked up before anything else: startup errors are included too.
installInstrumentation();
installBugReporting();
activateExtensions();
// AI tools of the core: published interfaces (skeletons).
registerInterfaceAiTools();
// Part ↔ sub-assembly and reserved envelopes: menus, dialogs, AI tools.
registerCollab();
emitStart();
// Modules' startup work (activation codes, local license) before applying the theme and before the first render.
await runStartup();
initTheme();
// Viewer mode: phone layout, read-only (viewer/ViewerApp.tsx); otherwise the whole application.
render(() => (viewerMode() ? <ViewerApp /> : <App />), document.getElementById("app")!);
endSplash();
// Deep link ?exemple=… / ?example=…: example assembly opened once the interface is up.
void openExampleFromUrl();
// Deep link ?model=<id>: community model (website, « Open online »).
void openModelFromUrl();
// Deep link ?project=<id> / ?repo=<address> (« Open in cadycam » badge of a README, permalink of a version).
if (!viewerMode()) openProjectFromUrl();
// Link /s/<id>#k=<key>: package sent to a phone, opened read-only without an account (share/receive.ts).
void openShareFromUrl();
// Mobile application (Capacitor): App Links and cadycam-viewer:// links received while it runs or at its launch.
if (viewerMode()) startMobileLinks(openShare);
// Desktop: documents double-clicked in the file manager.
installLaunchFiles();
// Catalog plugins reactivated as in the last session; then the documents left open by a crash are reopened.
// Viewer mode (phone, viewer.cadycam.com): documents shown read-only, nothing kept on the device for a later session.
if (viewerMode()) void restorePlugins();
else {
  installRecovery(restorePlugins());
  installAutosave();
}
