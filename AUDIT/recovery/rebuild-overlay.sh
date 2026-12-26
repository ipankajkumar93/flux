set -e
O=/tmp/ov; N=$O/upper.new
[ -f /tmp/failsafe ] && [ -d $O/upper ] && [ -s /tmp/r1.tgz ]
[ ! -e $N ] && [ ! -e $O/broken ]
mount -o remount,rw $O
cp -a $O/upper $N
find $N -type c -exec rm {} +
for d in sbin usr www lib etc/rc.d etc/init.d; do [ ! -d $N/$d ] || rm -r $N/$d; done
rm $N/etc/apk/world
rm -r $N/etc/flux $N/etc/umdns
tar -xzf /tmp/r1.tgz -C $N etc/flux etc/umdns
mkdir $N/etc/uci-defaults
for f in $(ls /etc/uci-defaults); do mknod $N/etc/uci-defaults/$f c 0 0; done
sync
echo "== new tree"; find $N ! -type c | sed "s#$N##" | sort
echo "markers: $(find $N -type c | wc -l) of $(ls /etc/uci-defaults | wc -l) first-boot scripts"
