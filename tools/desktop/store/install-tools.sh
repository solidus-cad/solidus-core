#!/usr/bin/env bash
# Tools of the Microsoft Store package on a Debian/Ubuntu build machine (as root, e.g. in the build container):
#   makemsix      Microsoft's open-source MSIX packer (github.com/microsoft/msix-packaging), built with packaging
#                 support (makelinux.sh --pack: validating parser, xerces, zlib of the SDK) → /usr/local/bin + libmsix.so
#   rsvg-convert  assets drawn from apps/desktop/icon.svg (librsvg2-bin)
#   osslsigncode  optional test signature of the MSIX for sideloading (APPX/MSIX support since 2.6)
#   openssl       self-signed test certificate
# Re-runnable: an installed makemsix is kept unless FORCE=1. MSIX_REF picks the msix-packaging tag or commit.
# About 600 MB during the build, removed at the end.
set -euo pipefail
MSIX_REF=${MSIX_REF:-master}
[ "$(id -u)" = 0 ] || { echo "à lancer en root (apt-get, /usr/local)" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends librsvg2-bin osslsigncode openssl ca-certificates git cmake make clang >/dev/null
osslsigncode --version 2>&1 | head -1

if command -v makemsix >/dev/null && [ "${FORCE:-0}" != 1 ]; then
  echo "makemsix déjà installé : $(command -v makemsix)"
  exit 0
fi
src=$(mktemp -d /tmp/msix-packaging.XXXXXX)
trap 'rm -rf "$src"' EXIT
git clone --quiet https://github.com/microsoft/msix-packaging.git "$src"
git -C "$src" checkout --quiet "$MSIX_REF"
(cd "$src" && ./makelinux.sh --pack >/tmp/makemsix-build.log 2>&1) || { tail -40 /tmp/makemsix-build.log; exit 1; }
install -m 755 "$src/.vs/bin/makemsix" /usr/local/bin/makemsix
install -m 644 "$src/.vs/lib/libmsix.so" /usr/local/lib/libmsix.so
ldconfig
makemsix 2>&1 | head -5 || true
echo "makemsix installé ($(git -C "$src" rev-parse --short HEAD))"
