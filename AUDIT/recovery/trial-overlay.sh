set -e
O=/tmp/ov; M=/tmp/merged; mkdir -p $M /tmp/ov/work.trial
mount -t overlay overlay -o ro,lowerdir=/,upperdir=$O/upper.new,workdir=$O/work.trial $M
set +e
echo "== must exist"; for f in sbin/init sbin/procd bin/ash bin/busybox lib/ld-musl-aarch64.so.1 usr/sbin/dropbear etc/init.d/network etc/init.d/dropbear etc/rc.d/S19dropbear etc/rc.d/S20network usr/sbin/dnsmasq etc/preinit etc/inittab usr/lib/lua www/cgi-bin/luci etc/apk/world lib/apk/db/installed etc/apk/keys/openwrt-25.12.pem etc/openwrt_release; do [ -e $M/$f ] && echo -n "ok " || echo "MISSING $f"; done; echo
echo "uci-defaults left: $(ls $M/etc/uci-defaults | wc -l)"
echo "rc.d: $(ls $M/etc/rc.d | wc -l) rom $(ls /etc/rc.d | wc -l)"
echo "chroot: $(chroot $M /bin/ash -c 'id -u; apk --version' 2>&1 | tr '\n' ' ')"
echo "packages: $(chroot $M apk list --installed 2>/dev/null | wc -l)"
for c in network wireless firewall dhcp system flux uhttpd dropbear rpcd usteer luci; do uci -c $M/etc/config show $c >/dev/null 2>&1 && echo -n "$c ok; " || echo "$c BAD"; done; echo
uci -c $M/etc/config get network.lan.ipaddr; uci -c $M/etc/config get flux.main 2>/dev/null; uci -c $M/etc/config show dropbear
ls -ld $M $M/etc $M/etc/config $M/etc/dropbear $M/etc/crontabs $M/etc/flux $M/etc/apk; ls -l $M/etc/dropbear $M/etc/shadow $M/etc/passwd $M/etc/config $M/etc/uhttpd.key
ls -ld /etc /etc/config /etc/dropbear /etc/crontabs /etc/shadow
find $O/upper.new ! -user root | head
md5sum $M/etc/apk/world /etc/apk/world $M/etc/config/flux
umount $M && rmdir $M && rm -r $O/work.trial; dmesg | grep -i overlay | tail -5
