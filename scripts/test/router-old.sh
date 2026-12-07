#!/bin/sh
# usage (inside a prepared 25.12+ router): router-old.sh "<packages>"
# Installs the OLDER flux .apk files found in /root/pk, points apk at the
# live signed feed (as the README does) and adds the test login (ut / test1234,
# limited to the flux ACL). Used by update-check.sh.
mkdir -p /etc/apk/keys /etc/apk/repositories.d
wget -q -O /etc/apk/keys/flux.pem https://ipankajkumar93.github.io/flux/keys/flux.pem
echo 'https://ipankajkumar93.github.io/flux/apk/packages.adb' > /etc/apk/repositories.d/flux.list
apk update >/dev/null 2>&1
for p in $1; do apk add --allow-untrusted /root/pk/${p}-*.apk >/dev/null 2>&1; done
printf 'test1234\ntest1234\n' | passwd root >/dev/null 2>&1
uci set rpcd.ut=login
uci set rpcd.ut.username=ut
uci set rpcd.ut.password='$p$root'
uci add_list rpcd.ut.read=flux
uci add_list rpcd.ut.write=flux
uci commit rpcd
uci -q set uhttpd.main.redirect_https=0
uci -q commit uhttpd
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
sleep 2
apk list -I 2>/dev/null | grep '^flux'
