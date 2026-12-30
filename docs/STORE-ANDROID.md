# Google Play listing: cadycam viewer (draft)

Android application `com.cadycam.viewer` (Capacitor, `packaging/mobile`, see its README for build, signing and App
Links). iPhone and iPad: no App Store listing; the same viewer installs from Safari as a PWA from
https://viewer.cadycam.com (Share › Add to Home Screen), with no Apple account.

Nothing here has been submitted. Status: **draft**.

## Store listing

**App name** (30 max): `cadycam viewer`

**Short description** (80 max)

- en: `View, measure and comment on cadycam parts, assemblies and drawings on your phone.` (79)
- fr: `Voir, mesurer et commenter pièces, assemblages et plans cadycam sur téléphone.` (78)

**Full description** (4000 max)

en:

> cadycam viewer opens on your phone the parts, assemblies and drawings sent from cadycam with **File › Send to
> phone** (scan the QR code), and the online projects of your account.
>
> - Full-screen 3D view: rotate, zoom, fit, isolate a part from the tree.
> - Measure: faces, edges, parts, distance between two points.
> - Comments pinned on the model, sent back to the person who shared it.
> - Motion studies replayed, drawings with pinch zoom.
> - Read-only: nothing on the phone can change the design.
>
> Privacy by design: a shared document is encrypted on the computer before it leaves it; the key is only in the link
> (never sent to our server), and the encrypted file is deleted after 3 days. No account needed to open a link; sign
> in only to see your online projects. No ads, no tracking.

fr:

> cadycam viewer ouvre sur votre téléphone les pièces, assemblages et plans envoyés depuis cadycam par **Fichier ›
> Envoyer au téléphone** (QR code), et les projets en ligne de votre compte.
>
> - Vue 3D plein écran : rotation, zoom, tout voir, isoler une pièce depuis l'arbre.
> - Mesure : faces, arêtes, pièces, distance entre deux points.
> - Commentaires épinglés sur le modèle, renvoyés à la personne qui a partagé.
> - Études Motion rejouées, plans avec zoom à deux doigts.
> - Lecture seule : rien sur le téléphone ne modifie la conception.
>
> Confidentialité dès la conception : un document partagé est chiffré sur l'ordinateur avant d'en sortir ; la clé
> n'est que dans le lien (jamais envoyée à notre serveur), et le fichier chiffré est supprimé au bout de 3 jours. Aucun
> compte pour ouvrir un lien ; connexion seulement pour voir vos projets en ligne. Sans publicité ni pistage.

**Category**: Productivity. **Tags**: CAD, 3D viewer, engineering. **Contact e-mail**: the support address of the
website. **Privacy policy URL**: the website's privacy page (must mention the viewer: shares kept 3 days, comments).

## Graphics

| Asset | Requirement | Source |
|---|---|---|
| App icon | 512 × 512 PNG, 32-bit allowed, no transparency recommended | `apps/desktop/src-tauri/icons/icon.png` on `#f4f6f9` (draft: `tmp-store-android/icon-512.png`) |
| Feature graphic | 1024 × 500, JPEG or 24-bit PNG, no alpha | draft `tmp-store-android/feature-graphic-1024x500.png` (to redo with the brand kit) |
| Phone screenshots | 2 to 8, each side 320 to 3840 px, **long side at most twice the short side** | the e2e captures of the viewer (`SHOTS=… e2e/viewer-mode.spec.ts`), 1082 × 2202 (ratio 2.04, refused as is): padded to 1101 × 2202 in `tmp-store-android/phone-fr-*.png` |

Screenshots to use (French listing, from `tmp-viewer-*.png`): 1 assembly opened from a link, 2 tree with an isolated
part, 3 comment pinned on the model, 5 distance measure, 6 Motion replay, 8 drawing sheet, 7 online projects.
English listing: shoot the same flow with the interface in English (`cad.lang=en`), viewport 412 × 732 (9:16).

## Data safety (answers for the Play Console form)

What the Android build contains: the viewer mode of the web application with the `account` and `drawing` modules,
**without the telemetry module** (no audience count, no Sentry crash reports, no consent dialog), no advertising or
analytics SDK. Native plugins: `@capacitor/app`, `@capacitor/browser` (no data sent).

| Question | Answer |
|---|---|
| Does the app collect or share user data? | Yes (account e-mail when the user signs in; comments on online projects) |
| Is all user data encrypted in transit? | Yes (HTTPS only, `allowMixedContent: false`) |
| Can users request deletion? | Yes: account deletion from the customer area of the website or by e-mail; shares are deleted automatically after 3 days, or at once by the sender |
| Data shared with third parties | None |

Data types declared as **collected**:

| Data type | Collected when | Optional | Linked to the user | Purposes |
|---|---|---|---|---|
| Personal info › Email address | sign-in (optional, only for online projects) | Yes | Yes | Account management, App functionality |
| Personal info › User IDs | sign-in (account identifier in the session token) | Yes | Yes | Account management, App functionality |
| App activity › Other user-generated content | comments written on a document of an online project (sent to the project's thread) | Yes | Yes | App functionality |

Not declared, and why:

- **Shared files and comments on a share link**: end-to-end encrypted on the sender's computer and on the phone (AES-256-GCM,
  key only in the link fragment, never sent to the server); the server stores ciphertext it cannot read, for 3 days.
  Play does not require end-to-end encrypted data to be declared as collected — check the current wording of the form
  ("data that is end-to-end encrypted") when filling it.
- **Name typed with a share comment**: inside the encrypted comment (same as above).
- **Crash logs, diagnostics, analytics**: none in the Android build.
- **Device or other IDs, location, contacts, photos**: none (no permission besides `INTERNET`).

Server side, as for every request: IP address in the web server logs (security, kept as stated in the privacy
policy).

## Content rating (IARC questionnaire)

- Category: Utility, Productivity, Communication or other.
- Violence, sexuality, language, controlled substances, gambling: none.
- User interaction: **yes, limited** — users can exchange comments on a shared document (sender and holders of the
  link) and within online projects (members); no public chat, no friend search. Public community projects are
  read-only in the viewer.
- Shares location: no. Digital purchases: none in the Android application (Premium is bought on the website or in
  the desktop application). **To check before submission**: the `account` module knows nothing of the viewer mode;
  no offer, price or Stripe link may be reachable inside the application (Play payments policy) — hide them when
  `window.CadycamMobile` is present if the sign-in dialog leads to them.
- Expected rating: Everyone / PEGI 3 (the UGC answer may add "Users interact").

Target audience: 18 and over (professional tool; avoids the Families policy). Ads: none. News app: no. Government
app: no. Health: no. Financial features: none.

## Steps in the Play Console (user)

1. **Developer account** (25 USD once): https://play.google.com/console/signup. As a sole proprietorship, either a
   *personal* account (identity check; new personal accounts must run a **closed test with at least 12 testers for
   14 days** before production access) or an *organisation* account (needs a D-U-N-S number for the business; no
   tester requirement). Verify the contact phone and e-mail.
2. **Create the app**: name `cadycam viewer`, default language, App, Free, declarations (policies, US export laws).
3. **App integrity › App signing**: keep Google Play App Signing (default). Generate the upload key outside git
   (`packaging/mobile/README.md`), build `KIND=release VERSION_CODE=1 builds/build-android-viewer.sh` with
   `CADYCAM_ANDROID_SIGNING`, upload the `.aab` to **Internal testing** first.
4. Copy the **SHA-256 of the app signing certificate** (and of the upload certificate) into
   `/etc/cad/android/assetlinks.json` (template `packaging/mobile/assetlinks.json.template`); deploy viewer.cadycam.com
   (`DEPLOY=yes builds/deploy-viewer32.sh`, after approval) so that `/.well-known/assetlinks.json` is served; check the
   App Links in Play Console › Deep links.
5. **Store listing**: texts and graphics above. **App content**: privacy policy URL, ads (no), app access (all
   features without login: give a test share link and, for projects, a test account), content rating, target
   audience, data safety (above).
6. **Testing**: internal test on real devices (see below), then closed test (12 testers × 14 days for a personal
   account), then **Production** with a staged rollout.
7. Each update: `VERSION_CODE` + 1.

Before the first upload, on the server side (approval needed): routes `/shares` deployed (wt-server-collab ccd11dd),
CORS of `api.cadycam.com` and `auth.cadycam.com` open to `https://viewer.cadycam.com` (the origin of the web view as
well), DNS of viewer.cadycam.com.

## Tests on real devices (to do)

- Android 7 (API 24) to 16: open a link from the QR code (App Link verified → application; not verified → browser),
  `cadycam-viewer://s/…`, cold start and app already open, back button, rotation.
- A large assembly on a 3–4 GB phone: memory warning, then « Open anyway ».
- Sign-in by e-mail; Google / GitHub sign-in waits for the `ext/account` change (packaging/mobile/README.md › Sign-in).
- iPhone (Safari): banner « Add to Home Screen », installed icon, start offline once visited, opening a link received
  in Messages / Mail (opens Safari, not the installed PWA: iOS limitation).
