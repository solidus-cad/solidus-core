# Linux packages

Three packages repackage the `.deb` of the full version published on GitHub (release `v<version>-full`). The built-in
updater of the application stays off in all three (FLATPAK_ID, SNAP, or `/usr/share/solidus/package-manager` installed
by the PKGBUILD, see apps/desktop/src-tauri/src/config.rs).

| Store | Files | Package ID |
|---|---|---|
| Flathub | `flatpak/com.solidus_cad.Solidus.yml`, `flatpak/com.solidus_cad.Solidus.metainfo.xml` | `com.solidus_cad.Solidus` |
| AUR | `aur/PKGBUILD`, `aur/.SRCINFO` | `solidus-bin` |
| Snap Store | `snap/snapcraft.yaml` | `solidus-cad` (the name `solidus` belongs to another account) |

The Flatpak ID differs from the application identifier (`com.solidus-cad.solidus`): Tauri does not allow `_`, and Flathub
replaces the `-` of the domain with `_`. Inside the sandbox, data lives in `~/.var/app/com.solidus_cad.Solidus/`.

New version: publish the GitHub releases first, then `packaging/bump.sh <version>`, complete the `<release>` of the
metainfo, and push each file to its store (below).

## AUR

1. Account on https://aur.archlinux.org, SSH public key in "My Account".
2. `git clone ssh://aur@aur.archlinux.org/solidus-bin.git && cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO solidus-bin/`
3. `cd solidus-bin && git add PKGBUILD .SRCINFO && git commit -m "solidus-bin <version>" && git push`

Test: `makepkg -si` on Arch (or in an `archlinux` container), `namcap PKGBUILD`.

## Flathub

1. Test: `flatpak install flathub org.gnome.Sdk//51 org.gnome.Platform//51`, then
   `flatpak-builder --user --install --force-clean build com.solidus_cad.Solidus.yml` and `flatpak run com.solidus_cad.Solidus`.
   Lint: `flatpak run --command=flatpak-builder-lint org.flatpak.Builder manifest com.solidus_cad.Solidus.yml`
   (`appstream-external-screenshot-url` in a local build is expected: Flathub's CI mirrors the screenshots).
2. Submission: fork https://github.com/flathub/flathub, branch from `new-pr`, add the two files at the root, open the
   pull request **against `new-pr`** titled "Add com.solidus_cad.Solidus". Reviewers ask about `--filesystem=home`:
   documents reference other files (assembly parts, drawings) by path.
3. Once merged, the repository github.com/flathub/com.solidus_cad.Solidus receives the updates.
4. Verified badge: on flathub.org (Developer portal), verify the domain solidus-cad.com by publishing the given token
   at `https://solidus-cad.com/.well-known/org.flathub.VerifiedApps.txt`.

## Snap Store

1. Account on https://snapcraft.io, then `snapcraft login` and `snapcraft register solidus-cad` (done on 2026-12-04).
2. Build: `cd packaging/snap && snapcraft pack` (LXD or Multipass), test with `sudo snap install --dangerous solidus_*.snap`.
3. `snapcraft upload --release=stable solidus-cad_<version>_amd64.snap`
