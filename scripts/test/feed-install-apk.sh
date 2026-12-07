#!/bin/sh
# Runs inside a prepared OpenWRT 25.12+ or snapshot router (see router-prep.sh):
# install from the published signed apk feed exactly as the README says, with
# signature checking on. Use after a release to prove the feed installs.
wget -q -O /etc/apk/keys/flux.pem https://ipankajkumar93.github.io/flux/keys/flux.pem
echo 'https://ipankajkumar93.github.io/flux/apk/packages.adb' > /etc/apk/repositories.d/flux.list
grep -h VERSION= /etc/os-release | head -1
apk update 2>&1 | tail -1
apk add flux-full flux-mesh 2>&1 | grep -E "flux|ERROR|WARNING|OK:" | tail -8
apk list -I 2>/dev/null | grep '^flux'
sleep 3
echo "redirect_https=$(uci -q get uhttpd.main.redirect_https)"
ubus list flux.mesh
echo '{}' | /usr/libexec/rpcd/flux.mesh call status | cut -c1-110
