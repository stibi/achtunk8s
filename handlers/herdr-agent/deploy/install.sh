#!/bin/sh
# Installs the package this script is in, for the user running it:
#   ~/.local/share/achtung-herdr-agent/<version>/, with `current` pointing at it
#   ~/.config/systemd/user/achtung-herdr-agent.service
#   ~/.config/achtung/herdr-agent.env, from the example, unless it is there already
# Run it again from a newer package to update: the service is restarted when it runs.
#   ./install.sh [--no-service]     # --no-service: files only, systemd isn't touched
set -eu

service=yes
[ "${1:-}" = "--no-service" ] && service=no
package=$(CDPATH='' cd -- "$(dirname -- "$(readlink -f -- "$0")")" && pwd)
if [ ! -f "$package/VERSION" ]; then
  echo "This is the repository's copy, not a package. Download a release, or build one with scripts/package.sh, and run the install.sh in it." >&2
  exit 1
fi
version=$(cat "$package/VERSION")
case $version in
  '' | *[!A-Za-z0-9.+_-]*)
    echo "This package's VERSION isn't a version: '$version'" >&2
    exit 1
    ;;
esac
home=$HOME/.local/share/achtung-herdr-agent
unit=achtung-herdr-agent.service
settings=${XDG_CONFIG_HOME:-$HOME/.config}/achtung/herdr-agent.env

mkdir -p "$home" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user" "$(dirname "$settings")"
if [ "$package" != "$home/$version" ]; then
  rm -rf "${home:?}/$version.new"
  cp -R "$package" "$home/$version.new"
  rm -rf "${home:?}/$version"
  mv "$home/$version.new" "$home/$version"
fi
# Swapped in one step: the service never finds `current` missing.
ln -sfn "$version" "$home/current.new"
mv -T "$home/current.new" "$home/current"
cp "$home/$version/systemd/$unit" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$unit"

fresh=no
if [ ! -e "$settings" ]; then
  # Private from the start: it will hold the handler's token.
  (umask 077 && cp "$home/$version/herdr-agent.env.example" "$settings")
  fresh=yes
fi

echo "Installed achtung-herdr-agent $version in $home/$version"
if [ "$service" = yes ]; then
  systemctl --user daemon-reload
  if systemctl --user is-active --quiet "$unit"; then
    systemctl --user restart "$unit"
    echo "Restarted $unit"
  fi
fi
if [ "$fresh" = yes ]; then
  echo "Now fill in $settings, then: systemctl --user enable --now $unit"
fi
