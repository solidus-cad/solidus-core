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
import { installLaunchFiles } from "./docfiles/launch.ts";
import { installRecovery } from "./docfiles/recoverySession.ts";
import { installAutosave } from "./docfiles/autosaveSession.ts";

// Splash screen (animated logo from the HTML): server gold sponsors, removed once the application is ready.
startSplash();
// Captures and bug log hooked up before anything else: startup errors are included too.
installInstrumentation();
installBugReporting();
activateExtensions();
emitStart();
// Modules' startup work (activation codes, local license) before applying the theme and before the first render.
await runStartup();
initTheme();
render(() => <App />, document.getElementById("app")!);
endSplash();
// Deep link ?exemple=… / ?example=…: example assembly opened once the interface is up.
void openExampleFromUrl();
// Deep link ?model=<id>: community model (website, « Open online »).
void openModelFromUrl();
// Desktop: documents double-clicked in the file manager.
installLaunchFiles();
// Catalog plugins reactivated as in the last session; then the documents left open by a crash are reopened.
installRecovery(restorePlugins());
installAutosave();
