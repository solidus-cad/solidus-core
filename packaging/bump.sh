#!/usr/bin/env bash
# Points the Linux packages at a new version: downloads the .deb of the GitHub release v<version>-full, then updates
# the version and SHA-256 in the Flatpak manifest, the PKGBUILD/.SRCINFO and snapcraft.yaml, and adds a <release> to
# the metainfo (to be completed with a description).
#   packaging/bump.sh 2026.2.2
set -euo pipefail
v="${1:?usage: packaging/bump.sh <version>}"
cd "$(dirname "${BASH_SOURCE[0]}")"
url="https://github.com/solidus-cad/solidus-core/releases/download/v$v-full/Solidus_${v}_amd64.deb"
sha="${SHA256:-$(curl -fsSL "$url" | sha256sum | cut -d' ' -f1)}"
echo "[bump] $v $sha"
sed -i -E "s|(url: https://github.com/solidus-cad/solidus-core/releases/download/v)[^/]+(-full/Solidus_)[^_]+(_amd64.deb)|\1$v\2$v\3|; s|^(\s+sha256: ).*|\1$sha|" flatpak/com.solidus_cad.Solidus.yml
sed -i -E "s|^pkgver=.*|pkgver=$v|; s|^pkgrel=.*|pkgrel=1|; s|^sha256sums=.*|sha256sums=('$sha')|" aur/PKGBUILD
sed -i -E "s|^(\s*pkgver = ).*|\1$v|; s|^(\s*pkgrel = ).*|\11|; s|(source = Solidus_)[^_]+(_amd64.deb::.*/v)[^/]+(-full/Solidus_)[^_]+|\1$v\2$v\3$v|; s|^(\s*sha256sums = ).*|\1$sha|" aur/.SRCINFO
sed -i -E "s|^version: .*|version: '$v'|; s|(source: https://github.com/solidus-cad/solidus-core/releases/download/v)[^/]+(-full/Solidus_)[^_]+(_amd64.deb)|\1$v\2$v\3|; s|(source-checksum: sha256/).*|\1$sha|" snap/snapcraft.yaml
grep -q "release version=\"$v\"" flatpak/com.solidus_cad.Solidus.metainfo.xml ||
  sed -i "s|  <releases>|  <releases>\n    <release version=\"$v\" date=\"$(date +%F)\">\n      <description>\n        <p>TODO</p>\n      </description>\n    </release>|" flatpak/com.solidus_cad.Solidus.metainfo.xml
git --no-pager diff --stat -- . 2>/dev/null || true
