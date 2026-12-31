#!/bin/sh
# usage: scripts/test/pair-checks.sh [old-flux.mesh]
# Pairing keys (U-PAIR) with three real OpenWrt 25.12 rootfs containers on a private network: fx-gw (Gateway),
# fx-ap (joins properly) and fx-x (a fake access point, then one that passes questions on, then an older Flux).
# With a flux.mesh from before pairing as $1 the mixed-version rows run too. Never touches a real router.
# Needs network for `apk add ucode-mod-digest`. Remove afterwards: docker rm -f fx-gw fx-ap fx-x; docker network rm fluxpair
set -u
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
OLD=${1:-}
IMG=${IMG:-ghcr.io/openwrt/rootfs:x86_64-25.12.7}
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail=0
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1: got '$2', want '$3'"; fail=1; fi; }
on() { c=$1; shift; docker exec -i "$c" sh -c "$*" 2>/dev/null; }
put() { docker cp "$1" "$2:$3" >/dev/null 2>&1; }
mesh() { c=$1; m=$2; printf '%s' "${3:-{\}}" | docker exec -i "$c" /usr/libexec/rpcd/flux.mesh call "$m" 2>/dev/null; }
field() { python3 -I -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1]))' "$1"; }

docker network create fluxpair >/dev/null 2>&1
for c in fx-gw fx-ap fx-x; do
  docker rm -f $c >/dev/null 2>&1
  docker run -d --name $c --network fluxpair "$IMG" /sbin/init >/dev/null 2>&1 || { echo "cannot start $c"; exit 1; }
done
sleep 8
ipof() { on "$1" "ip -4 -o addr show dev eth0 | awk '{print \$4}' | cut -d/ -f1 | head -1"; }
GW=$(ipof fx-gw); AP=$(ipof fx-ap); X=$(ipof fx-x)
new_flux() { put "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" "$1" /usr/libexec/rpcd/flux.mesh; }
for c in fx-gw fx-ap fx-x; do
  on $c 'apk update >/dev/null; apk add ucode-mod-digest curl >/dev/null; mkdir -p /usr/libexec/rpcd /usr/libexec/flux'
  new_flux $c
  put "$ROOT/openwrt/files-mesh/usr/libexec/flux/mesh-pair.uc" $c /usr/libexec/flux/mesh-pair.uc
  put "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.ap" $c /usr/libexec/rpcd/flux.ap
  put "$ROOT/openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json" $c /usr/share/rpcd/acl.d/flux-mesh-public.json
  put "$ROOT/openwrt/files/usr/share/rpcd/acl.d/flux.json" $c /usr/share/rpcd/acl.d/flux.json
  on $c "chmod +x /usr/libexec/rpcd/flux.mesh /usr/libexec/rpcd/flux.ap; touch /etc/config/flux; uci set flux.mesh=mesh; uci set flux.mesh.mesh_id=flux
    uci set network.lan.netmask=255.255.255.0; uci set network.lan.ipaddr=$(ipof $c); uci set network.lan.gateway=$GW; uci commit"
done
on fx-gw "uci set flux.mesh.role=controller; touch /etc/config/wireless
  uci set wireless.radio0=wifi-device; uci set wireless.radio0.band=5g; uci set wireless.t=wifi-iface; uci set wireless.t.device=radio0
  uci set wireless.t.network=lan; uci set wireless.t.mode=ap; uci set wireless.t.ssid=PairTest; uci set wireless.t.encryption=sae-mixed
  uci set wireless.t.key=pair-test-key; uci commit"
for c in fx-ap fx-x; do on $c "uci set flux.mesh.role=standalone; uci set dhcp.lan.ignore=1; uci -q delete network.wan; uci commit; printf 'pw\npw\n' | passwd root"  >/dev/null; done
for c in fx-gw fx-ap fx-x; do on $c '/etc/init.d/rpcd restart'; done
sleep 3

# Every router announces itself (no umdns in the containers): "fx-ap at $1, fx-x at $2"
announce() {
  printf '#!/bin/sh\ncase "$*" in *"umdns browse"*) cat /tmp/fake/u.json ;; *) exec /bin/ubus "$@" ;; esac\n' > "$T/ubus"
  printf '{"_flux._tcp":{"fx-ap":{"txt":"role=agent;mesh_id=flux;mode=monitor;name=ap","ipv4":"%s"},"fx-x":{"txt":"role=agent;mesh_id=flux;mode=adopt;name=x","ipv4":"%s"}}}' "$1" "$2" > "$T/u.json"
  on fx-gw 'mkdir -p /tmp/fake'; put "$T/ubus" fx-gw /tmp/fake/ubus; put "$T/u.json" fx-gw /tmp/fake/u.json; on fx-gw 'chmod +x /tmp/fake/ubus'
}
paired() { # address -> yes | no | old | not listed
  on fx-gw 'echo {} | PATH=/tmp/fake:$PATH /usr/libexec/rpcd/flux.mesh call nodes' > "$T/n.json"
  python3 -I -c 'import json,sys; print(next((n.get("paired") for n in json.load(open(sys.argv[1]))["nodes"] if n["ip"]==sys.argv[2]), "not listed"))' "$T/n.json" "$1"
}
settle() { n=0; while [ "$(paired "$1")" != yes ] && [ $n -lt 12 ]; do n=$((n + 1)); sleep 3; done; } # first answers can be late
login() { on "$1" 'ubus call session login "{\"username\":\"root\",\"password\":\"pw\"}"' | field ubus_rpc_session; }
pair() { mesh fx-gw pair_node "{\"ip\":\"$1\",\"session\":\"$2\",\"allow_http\":true}"; }
announce "$AP" "$X"

echo "--- joining"
is "added from the Gateway" "$(mesh fx-gw adopt "{\"ip\":\"$AP\",\"password\":\"pw\",\"mode\":\"monitor\",\"allow_http\":true}" | field ok)" True
# Its time service restarts during the join, which takes up to 30 s in a container: it cannot answer meanwhile.
settle "$AP"
is "it is paired" "$(paired "$AP")" yes
is "key files are for root only" "$(on fx-gw 'stat -c %a /etc/flux/mesh-keys.json 2>/dev/null || ls -l /etc/flux/mesh-keys.json | cut -c1-10') $(on fx-ap 'ls -l /etc/flux/mesh-key | cut -c1-10')" "$(on fx-gw 'stat -c %a /etc/flux/mesh-keys.json 2>/dev/null >/dev/null && echo 600 || echo -rw-------') -rw-------"
is "the access point trusts its Gateway" "$(mesh fx-ap check_gateway | field state)" member
is "no key in the settings or in the public answer" "$(on fx-ap 'K=$(jsonfilter -i /etc/flux/mesh-key -e @.key); { uci show flux; echo {} | /usr/libexec/rpcd/flux.mesh call identity; } | grep -c "$K"')" 0

K=$(on fx-ap 'cat /etc/flux/mesh-key'); N=00112233445566778899aabbccddeeff
mesh fx-ap identity "{\"nonce\":\"$N\",\"at\":\"$AP\"}" > "$T/i.json"
is "the proof is plain HMAC-SHA256 (checked with Python)" "$(K="$K" python3 -I -c 'import hashlib,hmac,json,os,sys
k=json.loads(os.environ["K"]); d=json.load(open(sys.argv[1]))
t="[ "+", ".join(json.dumps(x) for x in ["FP1:ap",sys.argv[2],k["kid"],sys.argv[3],d["role"],d["mode"],d["mesh_id"],d["join_id"],d["https_key"]])+" ]"
print(hmac.new(k["key"].encode(),t.encode(),hashlib.sha256).hexdigest()==d["proof"])' "$T/i.json" "$N" "$AP")" True

echo "--- a router that only says it belongs here"
on fx-x 'uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci set flux.mesh.join_id=0011223344556677; uci commit flux'
is "fake access point" "$(paired "$X")" no
# It passes the question on to the real access point and returns that answer as its own.
printf '#!/bin/sh\n[ "$1" = list ] && { echo "{\\"identity\\":{\\"nonce\\":\\"\\",\\"at\\":\\"\\",\\"kid\\":\\"\\"}}"; exit; }\nN=$(cat | jsonfilter -e @.nonce)\nuclient-fetch -q --no-check-certificate --header="Content-Type: application/json" --post-data="{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"call\\",\\"params\\":[\\"00000000000000000000000000000000\\",\\"flux.mesh\\",\\"identity\\",{\\"nonce\\":\\"$N\\",\\"at\\":\\"%s\\"}]}" -O - http://%s/ubus | jsonfilter -e "@.result[1]"\n' "$AP" "$AP" > "$T/relay"
put "$T/relay" fx-x /usr/libexec/rpcd/flux.mesh; on fx-x 'chmod +x /usr/libexec/rpcd/flux.mesh; /etc/init.d/rpcd restart'; sleep 2
is "the relay really returns a proof" "$(printf '{"nonce":"%s"}' 00112233445566778899aabbccddeeff | docker exec -i fx-x /usr/libexec/rpcd/flux.mesh call identity 2>/dev/null | grep -c proof)" 1
is "answer borrowed from the real one" "$(paired "$X")" no
is "the real one is still paired" "$(paired "$AP")" yes
if [ -n "$OLD" ]; then
  put "$OLD" fx-x /usr/libexec/rpcd/flux.mesh; on fx-x 'chmod +x /usr/libexec/rpcd/flux.mesh; /etc/init.d/rpcd restart'; sleep 2
  is "older Flux" "$(paired "$X")" old
  is "older Flux cannot be paired yet" "$(pair "$X" "$(login fx-x)" | field error)" needs_update
fi
new_flux fx-x; on fx-x 'chmod +x /usr/libexec/rpcd/flux.mesh; /etc/init.d/rpcd restart'; sleep 2

echo "--- an access point from before pairing gets its key after a sign-in"
is "wrong session" "$(pair "$X" 00112233445566778899aabbccddeeff | field error)" sign_in
is "nothing changed" "$(paired "$X")" no
is "signed in" "$(pair "$X" "$(login fx-x)" | field ok)" True
is "paired now" "$(paired "$X")" yes
is "a public caller cannot set a key" "$(on fx-x "uclient-fetch -q --header='Content-Type: application/json' --post-data='{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"00000000000000000000000000000000\",\"flux.mesh\",\"set_pair_key\",{\"kid\":\"0011223344556677\",\"key\":\"x\"}]}' -O - http://127.0.0.1/ubus" | grep -c -- '-32002')" 1

echo "--- a new address"
NEW=${X%.*}.240
docker exec --privileged fx-x sh -c "ip addr add $NEW/24 dev eth0; ip addr del $X/24 dev eth0; ip addr add $NEW/24 dev eth0" >/dev/null 2>&1
on fx-x "uci set network.lan.ipaddr=$NEW; uci commit network"
announce "$AP" "$NEW"
is "the address really changed" "$(on fx-x 'ip -4 addr show dev eth0' | grep -c "inet $NEW/")" 1
settle "$NEW"
is "still the same paired router" "$(paired "$NEW")" yes

echo "--- the Gateway proves itself too"
on fx-gw 'mv /etc/flux/mesh-keys.json /tmp/keys'
is "a Gateway without the key" "$(mesh fx-ap check_gateway | field state)" unproven
is "and it does not know the router either" "$(paired "$AP")" no
on fx-gw 'mv /tmp/keys /etc/flux/mesh-keys.json'

echo "--- the Gateway sends a sign-in only to the HTTPS key the access point proved (S-12)"
# ap_call <ip> [more args]: what the app sends for a sign-in. ap_says: "signed in" or the reason it was refused.
ap_call() { printf '{"ip":"%s","allow_http":true,"body":{"jsonrpc":"2.0","id":1,"method":"call","params":["00000000000000000000000000000000","session","login",{"username":"root","password":"pw"}]}%s}' "$1" "${2:-}" | docker exec -i fx-gw /usr/libexec/rpcd/flux.ap call call 2>/dev/null; }
ap_says() { ap_call "$@" | python3 -I -c 'import json,sys
d=json.load(sys.stdin); r=(d.get("response") or {}).get("result") or [None]
print("signed in over "+d["scheme"] if d.get("ok") and r[0]==0 else "unproven" if d.get("unproven") else d.get("error"))'; }
# The container's address is not on a br-lan the relay knows: tell it that eth0 is the LAN.
printf '#!/bin/sh\ncase "$*" in *"network.interface dump"*) echo %s ;; *"umdns browse"*) cat /tmp/fake/u.json ;; *) exec /bin/ubus "$@" ;; esac\n' "'{\"interface\":[{\"interface\":\"lan\",\"up\":true,\"proto\":\"static\",\"route\":[],\"ipv4-address\":[{\"address\":\"$GW\",\"mask\":24}]}]}'" > "$T/ubus2"
put "$T/ubus2" fx-gw /tmp/ubus2; on fx-gw 'chmod +x /tmp/ubus2; cp /bin/ubus /tmp/ubus.real; sed -i "s,/bin/ubus,/tmp/ubus.real," /tmp/ubus2 /tmp/fake/ubus; rm /bin/ubus; cp /tmp/ubus2 /bin/ubus'
cert_key() { docker exec "$1" cat /etc/uhttpd.crt 2>/dev/null > "$T/c.der"; { openssl x509 -inform DER -in "$T/c.der" -pubkey -noout 2>/dev/null || openssl x509 -in "$T/c.der" -pubkey -noout; } | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | base64; }
stored() { on fx-gw 'cat /etc/flux/mesh-keys.json' | python3 -I -c 'import json,sys; print(next((e.get("https_key") for e in json.load(sys.stdin).values() if e.get("ip")==sys.argv[1] and not e.get("removed")), "none"))' "$1"; }
is "it proves the key of its own certificate (openssl agrees)" "$(stored "$AP")" "$(cert_key fx-ap)"
is "the right router" "$(ap_says "$AP")" "signed in over https"
on fx-ap 'cp /etc/uhttpd.crt /tmp/crt; cp /etc/uhttpd.key /tmp/key'
OLDKEY=$(stored "$AP")
on fx-ap 'rm /etc/uhttpd.crt /etc/uhttpd.key; /etc/init.d/uhttpd restart'; sleep 6
is "a new certificate really is another key" "$([ "$(cert_key fx-ap)" != "$OLDKEY" ] && echo yes)" yes
is "it is learned from the next proof, nobody is asked" "$(ap_says "$AP") $([ "$(stored "$AP")" = "$(cert_key fx-ap)" ] && echo stored)" "signed in over https stored"

# In the middle: fx-x takes over the address of fx-ap, asks the real one for its proof and shows its own certificate.
on fx-ap 'cp /etc/flux/mesh-key /tmp/k; cp /usr/libexec/rpcd/flux.mesh /tmp/fm'
P=$(stored "$AP")
MID=$NEW
printf '#!/bin/sh\n[ "$1" = list ] && { echo "{\\"identity\\":{\\"nonce\\":\\"\\",\\"at\\":\\"\\",\\"kid\\":\\"\\"}}"; exit; }\nN=$(cat | jsonfilter -e @.nonce)\nuclient-fetch -q --no-check-certificate --header="Content-Type: application/json" --post-data="{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"call\\",\\"params\\":[\\"00000000000000000000000000000000\\",\\"flux.mesh\\",\\"identity\\",{\\"nonce\\":\\"$N\\",\\"at\\":\\"%s\\"}]}" -O - http://%s/ubus | jsonfilter -e "@.result[1]"\n' "$AP" "$AP" > "$T/relay2"
on fx-x 'cp /usr/libexec/rpcd/flux.mesh /tmp/fm; cp /etc/flux/mesh-key /tmp/k'
put "$T/relay2" fx-x /usr/libexec/rpcd/flux.mesh
on fx-x 'chmod +x /usr/libexec/rpcd/flux.mesh; /etc/init.d/rpcd restart'; sleep 3
# On the Gateway all traffic for fx-ap goes to fx-x (what ARP spoofing does); fx-x itself still reaches fx-ap.
docker exec --privileged fx-gw sh -c "apk add nftables >/dev/null 2>&1; nft add table ip mitm; nft 'add chain ip mitm out { type nat hook output priority -100; }'; nft add rule ip mitm out ip daddr $AP dnat to $MID" >/dev/null 2>&1
is "the traffic really goes to the one in the middle" "$(on fx-gw "curl -sk --pinnedpubkey 'sha256//$(cert_key fx-x)' -o /dev/null -w '%{http_code}' https://$AP/")" "$(on fx-gw "curl -sk -o /dev/null -w '%{http_code}' https://$MID/")"
is "it passes the proof on, so it looks paired" "$(paired "$AP")" yes
on fx-x 'logread 2>/dev/null | grep -c "login" > /tmp/before'
is "but it gets no password" "$(ap_says "$AP")" unproven
is "also not over plain HTTP" "$(printf '%s' "$(ap_says "$AP" ',"scheme":"http"')")" unproven
is "the key was not replaced" "$(stored "$AP")" "$P"
on fx-x 'mv /usr/libexec/rpcd/flux.mesh /tmp/relay; /etc/init.d/rpcd restart'; sleep 2
is "without any proof: refused too" "$(ap_says "$AP")" unproven
is "only after a sign-in by hand" "$(ap_says "$AP" ',"allow_unproven":true')" "signed in over https"
docker exec --privileged fx-gw nft delete table ip mitm >/dev/null 2>&1
on fx-x 'cp /tmp/fm /usr/libexec/rpcd/flux.mesh; chmod +x /usr/libexec/rpcd/flux.mesh; /etc/init.d/rpcd restart'; sleep 3
is "back to the real one" "$(ap_says "$AP") $(paired "$AP")" "signed in over https yes"

on fx-ap 'uci show uhttpd.main.listen_https > /tmp/lh; uci -q delete uhttpd.main.listen_https; uci commit uhttpd; /etc/init.d/uhttpd restart'; sleep 3
is "HTTPS switched off on it: proved, then the HTTP choice counts" "$(ap_says "$AP") [$(stored "$AP")]" "signed in over http []"
on fx-ap 'uci add_list uhttpd.main.listen_https=0.0.0.0:443; uci commit uhttpd; /etc/init.d/uhttpd restart'; sleep 3
is "and on again" "$(paired "$AP") $(ap_says "$AP") $([ "$(stored "$AP")" = "$(cert_key fx-ap)" ] && echo stored)" "yes signed in over https stored"
on fx-gw 'mv /usr/bin/curl /tmp/curl'
is "no curl: nothing is sent unchecked" "$(ap_says "$AP" | grep -c 'needs the curl package')" 1
on fx-gw 'mv /tmp/curl /usr/bin/curl; uci set flux.mesh.role=standalone; uci commit flux'
is "a router that is no Gateway: as before" "$(ap_says "$AP")" "signed in over https"
on fx-gw 'uci set flux.mesh.role=controller; uci commit flux'

echo "--- connected over Wi-Fi"
signal() { paired "$1" >/dev/null; python3 -I -c 'import json,sys; print(next((n.get("signal") for n in json.load(open(sys.argv[1]))["nodes"] if n["ip"]==sys.argv[2]), "not listed"))' "$T/n.json" "$1"; }
is "with a cable: no signal" "$(signal "$AP")" None
on fx-ap 'cat > /tmp/fake-bh.uc <<EOF
import * as uloop from "uloop";
import { connect } from "ubus";
uloop.init();
let c = connect();
c.publish("flux.backhaul", { status: { call: (req) => req.reply({ link: { signal: -58 } }) } });
uloop.run();
EOF
echo wireless > /tmp/flux-backhaul.way; (ucode /tmp/fake-bh.uc >/dev/null 2>&1 & echo $! > /tmp/fake-bh.pid)'; sleep 2
is "the Gateway lists its signal" "$(signal "$AP")" -58
is "but does not save it (flash)" "$(on fx-gw 'cat /etc/flux/mesh-peers.json /tmp/flux-mesh-peers.json | grep -c signal')" 0
on fx-ap 'kill $(cat /tmp/fake-bh.pid); rm -f /tmp/flux-backhaul.way'
is "cable again: no signal" "$(signal "$AP")" None

echo "--- removed"
is "removed" "$(mesh fx-gw remove_node "{\"ip\":\"$AP\"}" | field ok)" True
is "gone from the list" "$(paired "$AP")" "not listed"
is "it is told so, with proof" "$(mesh fx-ap check_gateway | field state)" removed
on fx-ap 'uci set flux.mesh.join_id=8899aabbccddeeff; uci commit flux'
is "a new join id does not bring it back" "$(paired "$AP")" "not listed"

echo "--- join code"
mesh fx-gw new_join_code > "$T/c.json"
arg() { python3 -I -c 'import json,sys; c=json.load(open(sys.argv[1])); print(json.dumps({"code":c["code"],"key":c["key"],"monitor":True,"ntp_sync":False,"country_sync":False}))' "$T/c.json"; }
is "joined again with a code" "$(mesh fx-ap join "$(arg)" | field ok)" True
is "back in the list, paired" "$(paired "$AP")" yes
is "the same code on a second router" "$(mesh fx-x join "$(arg)" | field ok)" True
is "the second one is not paired" "$(paired "$NEW")" no
is "the first one still is" "$(paired "$AP")" yes
is "left the mesh: key deleted" "$(mesh fx-ap leave | field ok) $(on fx-ap '[ -e /etc/flux/mesh-key ] && echo there || echo gone')" "True gone"

[ "$fail" = 0 ] && echo "PAIR CHECKS: ALL PASSED" || echo "PAIR CHECKS: FAILURES"
exit $fail
