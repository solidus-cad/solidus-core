import { parseShareLink } from "../share/format.ts";

/**
 * Links opened by the mobile application (Capacitor, packaging/mobile): Android App Links
 * `https://viewer.cadycam.com/s/<id>#k=<key>` and the custom scheme `cadycam-viewer://s/<id>#k=<key>` are routed to
 * the share they name, inside the web view; `cadycam-viewer://auth?…` ends a sign-in started in the system browser.
 * The native side (packaging/mobile/src/bridge.ts) exposes `window.CadycamMobile`; the key of a share link is never
 * logged.
 */

export const APP_SCHEME = "cadycam-viewer:";
export const AUTH_RETURN = "cadycam-viewer://auth";

/** Hosts whose `/s/<id>` links the application opens (the App Links of the viewer, and links of the full app). */
const SHARE_HOSTS = new Set(["viewer.cadycam.com", "app.cadycam.com"]);

export type AppLink = { kind: "share"; id: string; key: string } | { kind: "auth"; query: string } | null;

/** What an URL received by the application asks for. */
export function parseAppLink(raw: string): AppLink {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol === APP_SCHEME) {
    // cadycam-viewer://s/<id>#k=… : « s » is the host of the URL, the id its path.
    if (u.hostname === "auth") return { kind: "auth", query: u.search.replace(/^\?/, "") || u.hash.replace(/^#/, "") };
    if (u.hostname !== "s") return null;
    const link = parseShareLink(`https://${[...SHARE_HOSTS][0]}/s${u.pathname}${u.hash}`);
    return link ? { kind: "share", ...link } : null;
  }
  if (u.protocol !== "https:" || !SHARE_HOSTS.has(u.hostname.toLowerCase())) return null;
  const link = parseShareLink(u.href);
  return link ? { kind: "share", ...link } : null;
}

/** Native side of the Capacitor application (window.CadycamMobile). */
export interface MobileBridge {
  /** Every URL the application is opened with (launch URL included, given once). */
  onOpenUrl(cb: (url: string) => void): void;
  /** Opens a page in the system browser (Custom Tabs): sign-in with a provider, links to the website. */
  openExternal(url: string): Promise<void>;
  closeExternal?(): Promise<void>;
}

export const mobileBridge = (): MobileBridge | null => (globalThis as { CadycamMobile?: MobileBridge }).CadycamMobile ?? null;

let pendingAuth: ((query: string) => void) | null = null;

/** Mobile application: links received routed to `openShare` (share/receive.ts), sign-in returns to `mobileOAuth`. */
export function startMobileLinks(openShare: (id: string, key: string) => unknown): void {
  const bridge = mobileBridge();
  if (!bridge) return;
  bridge.onOpenUrl((url) => {
    const link = parseAppLink(url);
    if (link?.kind === "share") void openShare(link.id, link.key);
    else if (link?.kind === "auth" && pendingAuth) {
      pendingAuth(link.query);
      pendingAuth = null;
      void bridge.closeExternal?.().catch(() => undefined);
    }
  });
}

/**
 * Sign-in with a provider from the mobile application (RFC 8252: system browser, never the web view, which Google
 * refuses): `authorizeUrl` holds `{redirect}`, replaced by `cadycam-viewer://auth`; resolves with the query string of
 * the return (`code=…` or `error=…`), as the desktop's `oauth_loopback`. The auth server must allow this return address
 * (AUTH_REDIRECT_ALLOW_LIST).
 */
export async function mobileOAuth(authorizeUrl: string): Promise<string> {
  const bridge = mobileBridge();
  if (!bridge) throw new Error("no mobile bridge");
  const result = new Promise<string>((resolve) => (pendingAuth = resolve));
  await bridge.openExternal(authorizeUrl.replace("{redirect}", encodeURIComponent(AUTH_RETURN)));
  return result;
}
