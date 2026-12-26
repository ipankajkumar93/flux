set -e
T=/tmp/put; rm -rf $T; mkdir $T
tar -xzf /tmp/r.tgz -C $T www/flux usr/libexec/rpcd/flux.mesh
[ -s $T/www/flux/index.html ] && [ -s $T/usr/libexec/rpcd/flux.mesh ]
rm -rf /www/flux.new; cp -a $T/www/flux /www/flux.new
mv /www/flux /tmp/flux.pkg; mv /www/flux.new /www/flux
cp -a $T/usr/libexec/rpcd/flux.mesh /usr/libexec/rpcd/flux.mesh.new
mv /usr/libexec/rpcd/flux.mesh.new /usr/libexec/rpcd/flux.mesh
rm /etc/config/usteer.apk-new
/etc/init.d/rpcd reload
rm -rf $T /tmp/flux.pkg /tmp/r.tgz /tmp/fx /tmp/sim.txt; sync; echo put-done
