/**
 * AppxManifest.xml of the Microsoft Store package (MSIX, Windows 10 1809+ x64), see docs/STORE.md.
 * Pure functions: no file access, tested by store.test.mjs (`node --test tools/desktop/store/store.test.mjs`).
 */

/**
 * Placeholders kept until the Partner Center values are known (docs/STORE.md, « Steps »). Valid values (no underscore
 * in an Identity Name), so that a test package can be built and installed before the name is reserved.
 */
export const PLACEHOLDERS = {
  identityName: "STORE-IDENTITY-NAME",
  publisher: "CN=STORE-PUBLISHER",
  publisherDisplayName: "STORE-PUBLISHER-DISPLAY",
};

/** Explorer thumbnail handler of solidus_thumbnail.dll (same CLSID as apps/desktop/src-tauri/windows/hooks.nsh). */
export const THUMBNAIL_CLSID = "2d4edcf3-9d60-4b39-930d-a0afb5d77707";

/** File types of tauri.conf.json (bundle.fileAssociations), with their thumbnails (thumbnail-win: .vpart, .vasm). */
export const FILE_TYPES = [
  { name: "vpart", ext: ".vpart", mime: "application/x-solidus-part", fr: "Pièce cadycam", en: "cadycam part", thumbnail: true },
  { name: "vasm", ext: ".vasm", mime: "application/x-solidus-assembly", fr: "Assemblage cadycam", en: "cadycam assembly", thumbnail: true },
  { name: "vdrw", ext: ".vdrw", mime: "application/x-solidus-drawing", fr: "Mise en plan cadycam", en: "cadycam drawing", thumbnail: false },
];

/**
 * Package version: the application version YEAR.N.P becomes YEAR.N.P.0. Each part 0–65535; the fourth part is
 * reserved by the Store and must be 0. A pre-release suffix is refused (the Store has no such notion).
 */
export function msixVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(version ?? "").trim());
  if (!m) throw new Error(`version ${version} : attendu x.y.z (ex. 2026.3.2)`);
  const parts = m.slice(1, 4).map(Number);
  if (m[4] !== undefined && Number(m[4]) !== 0) throw new Error(`version ${version} : la 4e partie doit valoir 0 (réservée au Store)`);
  for (const p of parts) if (p > 65535) throw new Error(`version ${version} : partie ${p} > 65535`);
  return `${parts.join(".")}.0`;
}

/** XML text and attribute escaping. */
export function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Identity Name: 3–50 characters, letters, digits, dots and hyphens (Partner Center: « Package/Identity/Name »). */
export function checkIdentityName(name) {
  if (!/^[A-Za-z0-9.-]{3,50}$/.test(name)) throw new Error(`Identity Name invalide : ${name}`);
  return name;
}

/** Publisher: distinguished name given by Partner Center (« Package/Identity/Publisher »), e.g. CN=1A2B3C4D-…. */
export function checkPublisher(publisher) {
  if (!/^CN=[^,]/.test(publisher) || publisher.length > 8192) throw new Error(`Publisher invalide (attendu CN=…) : ${publisher}`);
  return publisher;
}

/** True while one of the Partner Center values is still a placeholder: the package is then for local tests only. */
export function usesPlaceholders(p) {
  const values = [p.identityName ?? PLACEHOLDERS.identityName, p.publisher ?? PLACEHOLDERS.publisher, p.publisherDisplayName ?? PLACEHOLDERS.publisherDisplayName];
  return values.some((v) => Object.values(PLACEHOLDERS).some((ph) => String(v).includes(ph.replace(/^CN=/, ""))));
}

/**
 * @param {object} p
 * @param {string} p.version            application version (2026.3.2)
 * @param {string} [p.identityName]     Partner Center Identity Name
 * @param {string} [p.publisher]        Partner Center Publisher (CN=…)
 * @param {string} [p.publisherDisplayName]
 * @param {string} [p.displayName]      product name (cadycam)
 * @param {string} [p.description]
 * @param {string} [p.executable]       main executable at the package root
 * @param {boolean} [p.thumbnails]      Explorer thumbnail handler (solidus_thumbnail.dll), default true
 * @param {string} [p.minVersion]       Windows 10 1809 = 10.0.17763.0
 * @param {string} [p.maxVersionTested]
 * @param {string[]} [p.languages]
 * @returns {string} AppxManifest.xml
 */
export function renderManifest(p) {
  const identityName = checkIdentityName(p.identityName ?? PLACEHOLDERS.identityName);
  const publisher = checkPublisher(p.publisher ?? PLACEHOLDERS.publisher);
  const publisherDisplayName = p.publisherDisplayName ?? PLACEHOLDERS.publisherDisplayName;
  const displayName = p.displayName ?? "cadycam";
  const description = p.description ?? "cadycam — CAO mécanique / Mechanical CAD";
  const executable = p.executable ?? "cad-desktop.exe";
  const thumbnails = p.thumbnails ?? true;
  const languages = p.languages ?? ["fr-FR", "en-US"];
  const minVersion = p.minVersion ?? "10.0.17763.0";
  const maxVersionTested = p.maxVersionTested ?? "10.0.26100.0";
  const x = xmlEscape;

  const fileTypes = FILE_TYPES.map(
    (t) => `        <uap:Extension Category="windows.fileTypeAssociation">
          <uap:FileTypeAssociation Name="${t.name}">
            <uap:DisplayName>${x(t.en)}</uap:DisplayName>
            <uap:Logo>Assets\\FileIcon.png</uap:Logo>
            <uap:SupportedFileTypes>
              <uap:FileType ContentType="${x(t.mime)}">${t.ext}</uap:FileType>
            </uap:SupportedFileTypes>${
              thumbnails && t.thumbnail
                ? `
            <desktop2:ThumbnailHandler Clsid="${THUMBNAIL_CLSID}"/>`
                : ""
            }
          </uap:FileTypeAssociation>
        </uap:Extension>`,
  ).join("\n");

  const comServer = thumbnails
    ? `
        <com:Extension Category="windows.comServer">
          <com:ComServer>
            <com:SurrogateServer DisplayName="${x(displayName)} thumbnails">
              <com:Class Id="${THUMBNAIL_CLSID}" Path="solidus_thumbnail.dll" ThreadingModel="STA"/>
            </com:SurrogateServer>
          </com:ComServer>
        </com:Extension>`
    : "";

  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by tools/desktop/store/manifest.mjs: do not edit, see docs/STORE.md. -->
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap3="http://schemas.microsoft.com/appx/manifest/uap/windows10/3"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  xmlns:desktop2="http://schemas.microsoft.com/appx/manifest/desktop/windows10/2"
  xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10"
  IgnorableNamespaces="uap uap3 rescap desktop2 com">
  <Identity Name="${x(identityName)}" Publisher="${x(publisher)}" Version="${msixVersion(p.version)}" ProcessorArchitecture="x64"/>
  <Properties>
    <DisplayName>${x(displayName)}</DisplayName>
    <PublisherDisplayName>${x(publisherDisplayName)}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="${x(minVersion)}" MaxVersionTested="${x(maxVersionTested)}"/>
  </Dependencies>
  <Resources>
${languages.map((l) => `    <Resource Language="${x(l)}"/>`).join("\n")}
  </Resources>
  <Applications>
    <Application Id="cadycam" Executable="${x(executable)}" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="${x(displayName)}" Description="${x(description)}" BackgroundColor="transparent"
        Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\\Wide310x150Logo.png" Square310x310Logo="Assets\\LargeTile.png"
          Square71x71Logo="Assets\\SmallTile.png" ShortName="${x(displayName)}"/>
        <uap:SplashScreen Image="Assets\\SplashScreen.png"/>
      </uap:VisualElements>
      <Extensions>
${fileTypes}
        <uap3:Extension Category="windows.protocol">
          <uap3:Protocol Name="cadycam" Parameters="&quot;%1&quot;"/>
        </uap3:Extension>${comServer}
      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <Capability Name="internetClient"/>
    <rescap:Capability Name="runFullTrust"/>
  </Capabilities>
</Package>
`;
}
