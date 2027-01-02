#!/usr/bin/ucode
// Puts the way to the internet back after a VPN connection that carried all traffic went down.
//
// VERIFIED on 25.12.7 (plain ifup/ifdown, no Flux): netifd REPLACES the default route of the internet line with the one
// of a tunnel of the same metric, and when the tunnel goes, its route goes and the one of the line does not come back.
// netifd still lists it, so nothing repairs it until the line reconnects: the whole home is offline.
// /etc/hotplug.d/iface/97-flux-route starts this when an interface goes down, whoever took it down (Flux, LuCI, ssh).
//
// Only what netifd itself lists as active is added, and never over a route that is there (`add`, not `replace`).
// IPv4 only: the IPv6 default routes of netifd carry a source prefix, so a tunnel does not replace them.
import { popen } from 'fs';

const TUNNELS = ['wireguard', 'openvpn'];
const isIp4 = (s) => type(s) == 'string' && !!match(s, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/);

function read(cmd) {
	let p = popen(cmd + ' 2>/dev/null', 'r');
	if (!p) return '';
	let txt = p.read('all') || '';
	p.close();
	return txt;
}

// The default routes netifd has switched on: [{ name, dev, via, src, metric, tunnel }]. Other tables (pbr, mwan3) stay out.
function wanted() {
	let dump;
	try { dump = json(read('ubus -t 10 call network.interface dump')); } catch (e) { return []; }
	let list = [];
	for (let i in dump?.interface || []) {
		if (i.up !== true || type(i.l3_device) != 'string' || !match(i.l3_device, /^[a-zA-Z0-9._@-]{1,15}$/)) continue;
		for (let r in i.route || []) {
			if (r.target != '0.0.0.0' || r.mask != 0 || r.table) continue;
			let from = split(r.source || '', '/');
			push(list, {
				name: i.interface,
				dev: i.l3_device,
				via: isIp4(r.nexthop) && r.nexthop != '0.0.0.0' ? r.nexthop : null,
				src: isIp4(from[0]) && from[0] != '0.0.0.0' && from[1] == '32' ? from[0] : null,
				metric: int(r.metric || i.metric || 0), // one of the interface is not repeated in its routes
				tunnel: index(TUNNELS, i.proto) >= 0
			});
		}
	}
	// Another tunnel that is still on comes before the line: its owner wants the traffic in there.
	return [...filter(list, (r) => r.tunnel), ...filter(list, (r) => !r.tunnel)];
}

// Metrics that have a default route in the main table.
function present() {
	let have = {};
	for (let l in split(read('ip -4 route show table main'), '\n')) {
		if (!match(l, /^default( |$)/)) continue;
		let m = match(l, / metric ([0-9]+)/);
		have[m ? m[1] : '0'] = true;
	}
	return have;
}

let have = present(), added = [];
for (let r in wanted()) {
	if (have['' + r.metric]) continue;
	let cmd = ['ip', '-4', 'route', 'add', 'default'];
	if (r.via) push(cmd, 'via', r.via);
	push(cmd, 'dev', r.dev, 'proto', 'static');
	if (r.src) push(cmd, 'src', r.src);
	if (r.metric) push(cmd, 'metric', '' + r.metric);
	// "onlink": a provider with a gateway outside the network of the address.
	if (system(cmd, 5000) != 0 && !(r.via && system([...cmd, 'onlink'], 5000) == 0)) continue;
	have['' + r.metric] = true;
	push(added, r.name);
	system(['logger', '-t', 'flux', `The internet route of ${r.name} was gone after another interface went down; put back`], 5000);
}
print(sprintf('%J\n', { added }));
