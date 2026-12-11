#!/usr/bin/env bash
# Holds a packed archive to what it promises: its checksum, an install into an empty home,
# and a start that stops at the missing settings, by name.
#   handlers/herdr-agent/scripts/try-package.sh <archive>
set -euo pipefail

archive=$(readlink -f "$1")
(cd "$(dirname "$archive")" && sha256sum --check --quiet "$(basename "$archive").sha256")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/unpacked" "$work/home"
tar -xzf "$archive" -C "$work/unpacked"
package=$(find "$work/unpacked" -mindepth 1 -maxdepth 1 -type d)
HOME=$work/home XDG_CONFIG_HOME='' "$package/install.sh" --no-service > /dev/null

installed=$work/home/.local/share/achtung-herdr-agent/current/bin/achtung-herdr-agent
status=0
# Without the caller's settings: only what a fresh install has.
env -i HOME="$HOME" PATH="$PATH" "$installed" < /dev/null > "$work/out" 2>&1 || status=$?
if [[ $status -ne 78 ]] || ! grep -q '^ACHTUNG_URL is required$' "$work/out"; then
  echo "Expected the packed handler to stop at its missing settings (exit 78), got $status:" >&2
  cat "$work/out" >&2
  exit 1
fi
[[ $(stat -c %a "$work/home/.config/achtung/herdr-agent.env") == 600 ]] ||
  { echo "The settings file must be private (600)" >&2; exit 1; }
echo "The package installs and starts: $(cat "$package/VERSION")"
