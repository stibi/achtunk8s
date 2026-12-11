#!/usr/bin/env bash
# Packs the handler into one archive that runs with nothing but Node 24: the handler's and
# the SDK's sources, a launcher, an installer, the systemd unit and the example environment
# file.
#   handlers/herdr-agent/scripts/package.sh [build-number]
# Prints the archive's path. The version is package.json's, with the build number when given
# (the release workflow passes the commit count): 0.1.0 or 0.1.0-212.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$here/../.." && pwd)
version=$(node -p 'require(process.argv[1]).version' "$here/package.json")
build=${1:-}
if [[ -n "$build" && ! "$build" =~ ^[0-9]+$ ]]; then
  echo "The build number must be a whole number, not '$build'" >&2
  exit 1
fi
version=${version}${build:+-$build}
name=achtung-herdr-agent-$version
out=$here/dist
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/$name"/{bin,handlers/herdr-agent,sdk/typescript,systemd}
cp -R "$here/src" "$here/package.json" "$here/README.md" "$stage/$name/handlers/herdr-agent/"
cp -R "$root/sdk/typescript/src" "$root/sdk/typescript/package.json" "$stage/$name/sdk/typescript/"
# Linked, not copied into node_modules: Node runs TypeScript sources only from outside it.
mkdir -p "$stage/$name/handlers/herdr-agent/node_modules/@achtung"
ln -s ../../../../sdk/typescript "$stage/$name/handlers/herdr-agent/node_modules/@achtung/handover-sdk"
cp "$here/deploy/achtung-herdr-agent" "$stage/$name/bin/"
cp "$here/deploy/achtung-herdr-agent.service" "$stage/$name/systemd/"
cp "$here/deploy/herdr-agent.env.example" "$here/deploy/install.sh" "$stage/$name/"
printf '%s\n' "$version" > "$stage/$name/VERSION"
chmod 755 "$stage/$name/bin/achtung-herdr-agent" "$stage/$name/install.sh"

mkdir -p "$out"
# The same archive for the same sources: sorted, without who packed it or when.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='2026-01-01 00:00:00Z' \
  -C "$stage" -czf "$out/$name.tar.gz" "$name"
(cd "$out" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
echo "$out/$name.tar.gz"
