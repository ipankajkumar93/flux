#!/bin/bash
# Runs INSIDE the OpenWrt SDK container (started by build-apk.sh): build the
# flux .apk packages from the feed mounted at /feed into /out.
set -e
cd /builder
[ -d ./scripts ] || { [ -x ./setup.sh ] && ./setup.sh; }
echo "src-link flux /feed" >> feeds.conf.default
./scripts/feeds update flux >/dev/null 2>&1
./scripts/feeds install -p flux -a >/dev/null 2>&1
make defconfig >/dev/null 2>&1
make package/flux/compile -j4 >/dev/null 2>&1 || make package/flux/compile V=s
for f in bin/packages/*/flux/*.apk; do
  [ -e "$f" ] && cp "$f" /out/
done
