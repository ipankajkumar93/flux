#!/usr/bin/ucode
// Flux: the Gateway's Guest and IoT Wi-Fi on an Adopted AP (TO_DO F-1).
//
// Each network has a lane of its own to the Gateway: a tagged VLAN on top of the LAN bridge, joined with the Wi-Fi
// networks in a bridge br-fx-<id>. The LAN itself is not changed. This access point has no address in that bridge
// and takes nothing from it (rules()), so its devices meet only the Gateway, which gives addresses and has the
// firewall. A network is broadcast only after check() heard the Gateway through the lane: a switch in between may
// drop the tag, or take it off and so mix the network with the LAN.
//
//   ap-nets.uc apply < {"nets":[…]}   write what the Gateway sent; prints 1 when something changed, 0 when not
//   ap-nets.uc up                     after a change, at boot and when a lane comes up: filter, then check
//   ap-nets.uc rules                  the filter only (before the network starts)
//   ap-nets.uc drop                   remove everything (leaving, or no longer an Adopted AP)
//   ap-nets.uc status                 "guest:ok iot:blocked"
'use strict';

import { cursor } from 'uci';
import { open, popen, readfile, rename, stdin, unlink, writefile } from 'fs';

const IDS = ['guest', 'iot'];
const PRE = 'flux_net_';                       // every section of ours, in network and wireless
const STATE = '/var/run/flux-ap-nets.json';
const LOCK = '/var/run/flux-ap-nets.lock';
const ASK = getenv('FLUX_NET_ASK') || 'udhcpc -f -q -n -R -t 4 -T 2 -s /usr/libexec/flux/ap-nets-ask -i';
const WAKE = '/var/run/flux-ap-nets.wake';
// Seconds until the next question (the last one again and again): after a power cut the Gateway is slower.
const WAITS = map(split(getenv('FLUX_NET_WAITS') || '5 10 20 30 60 120 300', ' '), (s) => +s);
const PATIENCE = 5; // questions without an answer (3 minutes) until a network on the air is taken off: guests get no address
const ENC = ['none', 'owe', 'psk2', 'psk2+ccmp', 'psk-mixed', 'psk-mixed+ccmp', 'psk', 'sae', 'sae-mixed'];
const bridge = (id) => 'br-fx-' + id;
const log = (msg) => system(['logger', '-t', 'flux-ap-nets', msg], 2000);
const yes = (v) => v === true || v === 1 || v === '1';

function read(c, config) {
	c.load(config);
	return c.get_all(config) || {};
}
const mine = (all) => filter(keys(all), (k) => substr(k, 0, length(PRE)) == PRE);

// Everything comes from another router: only what is exactly right goes into the settings.
function valid(n) {
	if (type(n) != 'object' || index(IDS, n.id) < 0) return null;
	if (type(n.vid) != 'int' || n.vid < 2 || n.vid > 4094) return null;
	if (!match('' + n.gw, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/) || !match('' + n.mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) return null;
	let wifi = [];
	for (let s in (type(n.ssids) == 'array' ? slice(n.ssids, 0, 8) : [])) {
		if (type(s) != 'object') return null;
		let open_ = s.enc == 'none' || s.enc == 'owe';
		if (type(s.ssid) != 'string' || !length(s.ssid) || length(s.ssid) > 32 || match(s.ssid, /[[:cntrl:]]/)) return null;
		if (index(ENC, s.enc) < 0 || index(['2g', '5g', '6g'], s.band) < 0) return null;
		if (!open_ && (type(s.key) != 'string' || length(s.key) < 8 || length(s.key) > 64 || match(s.key, /[[:cntrl:]]/))) return null;
		push(wifi, { ...s, open: open_ });
	}
	return { id: n.id, vid: n.vid, gw: '' + n.gw, mac: '' + n.mac, isolate: n.isolate !== false, wifi };
}

function lanBridge(net) {
	let dev = net.lan?.device;
	if (type(dev) != 'string') return null;
	dev = split(dev, '.')[0]; // VLAN Mode: the LAN is br-lan.<id>
	for (let k, s in net) if (s['.type'] == 'device' && s.name == dev && s.type == 'bridge') return s;
	return null;
}

function wantedNetwork(nets, net) {
	let lan = lanBridge(net), out = {};
	if (!lan) return out;
	let filtering = length(filter(values(net), (s) => s['.type'] == 'bridge-vlan' && s.device == lan.name)) > 0;
	for (let n in nets) {
		let port = lan.name + '.' + n.vid, base = PRE + n.id;
		out[base + '_vlan'] = { '.type': 'device', type: '8021q', ifname: lan.name, vid: '' + n.vid, name: port, ipv6: '0' };
		out[base + '_dev'] = { '.type': 'device', type: 'bridge', name: bridge(n.id), ports: [port], bridge_empty: '1', ipv6: '0' };
		out[base] = {
			'.type': 'interface', proto: 'none', device: bridge(n.id),
			flux_gw: n.gw, flux_mac: n.mac, flux_isolate: n.isolate ? '1' : '0'
		};
		if (filtering) {
			let ports = type(lan.ports) == 'array' ? lan.ports : filter(split('' + (lan.ports || ''), ' '), length);
			out[base + '_tag'] = { '.type': 'bridge-vlan', device: lan.name, vlan: '' + n.vid, ports: map(ports, (p) => p + ':t') };
		}
	}
	return out;
}

function wantedWifi(nets, wifi, wnm, old) {
	let out = {};
	for (let radio, r in wifi) {
		if (r['.type'] != 'wifi-device') continue;
		let band = '' + (r.band || '');
		for (let n in nets) {
			let i = 0, seen = {};
			for (let s in n.wifi) {
				if (s.band != band || seen[s.ssid]) continue;
				seen[s.ssid] = true;
				let id = PRE + n.id + '_' + radio + (i ? '_' + i : '');
				i++;
				let v = { '.type': 'wifi-iface', device: radio, mode: 'ap', network: PRE + n.id, ssid: s.ssid, encryption: s.enc };
				if (!s.open) v.key = s.key;
				if (yes(s.hidden)) v.hidden = '1';
				if (n.isolate) { v.isolate = '1'; v.bridge_isolate = '1'; }
				if (match('' + s.pmf, /^[012]$/)) v.ieee80211w = '' + s.pmf;
				if ((s.macfilter == 'allow' || s.macfilter == 'deny') && type(s.maclist) == 'array') {
					let macs = filter(map(s.maclist, (m) => '' + m), (m) => match(m, /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/));
					if (length(macs)) { v.macfilter = s.macfilter; v.maclist = macs; }
				}
				// As the Gateway has it: the same roaming as the main Wi-Fi for guests, none for IoT devices.
				if (yes(s.roaming) && !s.open) {
					v.ieee80211r = '1'; v.ft_over_ds = '0'; v.ieee80211k = '1';
					// Without one OpenWrt makes the roaming code from the name, the same on every router.
					if (match('' + s.mdomain, /^[0-9A-Fa-f]{4}$/)) v.mobility_domain = s.mdomain;
					if (wnm) { v.ieee80211v = '1'; v.bss_transition = '1'; }
				}
				// Off until its lane has been checked. One that was on the air on the same lane stays there.
				if (!old[id] || old[id].disabled == '1') v.disabled = '1';
				out[id] = v;
			}
		}
	}
	return out;
}

// Replaces our sections with `want`; true when anything changed. Sections of other names are never touched.
function store(c, config, want) {
	let all = read(c, config), changed = false;
	for (let id in mine(all)) if (!want[id]) { c.delete(config, id); changed = true; }
	for (let id, v in want) {
		let cur = all[id], same = cur && cur['.type'] == v['.type'];
		for (let k, x in v) if (same && sprintf('%J', cur[k]) != sprintf('%J', x)) same = false;
		for (let k in keys(cur || {})) if (substr(k, 0, 1) != '.' && !(k in v)) same = false;
		if (same) continue;
		changed = true;
		if (cur) c.delete(config, id);
		c.set(config, id, v['.type']);
		for (let k, x in v) if (substr(k, 0, 1) != '.') c.set(config, id, k, x);
	}
	if (changed) c.commit(config);
	return changed;
}

function apply(nets) {
	let c = cursor(), net = read(c, 'network'), wifi = read(c, 'wireless');
	let want = wantedNetwork(nets, net);
	if (length(nets) && !length(want)) return false; // no LAN bridge to put a lane on
	// A lane with another number has to be checked again.
	let kept = {};
	for (let id, s in wifi) {
		let n = filter(nets, (x) => s.network == PRE + x.id)[0];
		if (n && net[PRE + n.id + '_vlan']?.vid == '' + n.vid) kept[id] = s;
	}
	let wnm = system('hostapd -v11v >/dev/null 2>&1 || wpad -v11v >/dev/null 2>&1') == 0;
	let a = store(c, 'network', want);
	let b = store(c, 'wireless', wantedWifi(nets, wifi, wnm, kept));
	return a || b;
}

// What the settings say now: [{ id, port, gw, mac, isolate, on }]
function lanes() {
	let c = cursor(), net = read(c, 'network'), out = [];
	for (let id in IDS) {
		let i = net[PRE + id], v = net[PRE + id + '_vlan'];
		if (i && v) push(out, { id, port: v.name, gw: i.flux_gw, mac: i.flux_mac, isolate: i.flux_isolate != '0' });
	}
	return out;
}

// This access point has no address in these networks, but Linux would still answer for its LAN address there.
// Between two access points the lane is one network: with device isolation on, only the Gateway may speak on it.
// 0x88b7: the routers ask each other for the key of a device that walks (hostapd, 802.11r; the content is encrypted). The
// sender is the access point's Wi-Fi address, not the Gateway's. Without it no guest ever roams fast (HW-161).
// 0x0006: a length, not a type: the frame of six bytes with which the other access point says "this device is here now".
// It has no room for anything else. Without it this one keeps the device registered (HW-158); roam-leftover.uc sends it.
function rules() {
	let list = lanes(), text = 'table inet flux_ap_nets {}\ndelete table inet flux_ap_nets\ntable netdev flux_ap_nets {}\ndelete table netdev flux_ap_nets\n';
	if (length(list)) {
		text += 'table inet flux_ap_nets {\n';
		text += '\tchain to_router { type filter hook input priority -300; policy accept; iifname "br-fx-*" drop; }\n';
		text += '\tchain through_router { type filter hook forward priority -300; policy accept; iifname "br-fx-*" drop; oifname "br-fx-*" drop; }\n}\n';
		let ports = filter(list, (l) => l.isolate && match('' + l.mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) && match('' + l.port, /^[A-Za-z0-9._-]{1,15}$/) &&
			readfile('/sys/class/net/' + l.port + '/ifindex') != null);
		if (length(ports)) {
			text += 'table netdev flux_ap_nets {\n';
			for (let l in ports)
				text += `\tchain lane_${l.id} { type filter hook ingress device "${l.port}" priority 0; policy accept; ether type != { 0x0006, 0x88b7 } ether saddr != ${l.mac} drop; }\n`;
			text += '}\n';
		}
	}
	let p = popen('nft -f - 2>/dev/null', 'w');
	p.write(text);
	return p.close() == 0;
}

function remember(id, state) {
	let all = {};
	try { all = json(readfile(STATE) || '{}'); } catch (e) {}
	all[id] = state;
	writefile(STATE + '.new', sprintf('%J', all));
	rename(STATE + '.new', STATE);
}

// Who hands out addresses on this lane? ok = the Gateway, for this network; mixed = somebody else; '' = nobody.
function ask(l) {
	let p = popen(ASK + ' ' + bridge(l.id) + ' 2>/dev/null', 'r'), said = p.read('all') || '';
	p.close();
	let m = match(said, /heard ([0-9.]+)/);
	return !m ? '' : m[1] == l.gw ? 'ok' : 'mixed';
}

function broadcast(id, on) {
	let c = cursor(), changed = false;
	for (let k, s in read(c, 'wireless')) {
		if (s.network != PRE + id || substr(k, 0, length(PRE)) != PRE || (s.disabled == '1') == !on) continue;
		if (on) c.delete('wireless', k, 'disabled'); else c.set('wireless', k, 'disabled', '1');
		changed = true;
	}
	if (changed) c.commit('wireless');
	return changed;
}

// One at a time: false when another one is at work. A second call only wakes that one, which then looks at everything again.
function look() {
	// 'e': programs started here must not keep the lock. ap-revive.uc runs on for a while, and every call until its
	// end would be lost: no filter and no check after a restart of the network.
	let lock = open(LOCK, 'we');
	if (!lock || !lock.lock('xn')) return false;
	let known = {}, next = 0, filtered = false;
	while (true) {
		if (readfile(WAKE) != null) {
			unlink(WAKE);
			known = {};
			next = 0;
			filtered = rules();
			for (let l in lanes()) remember(l.id, 'checking');
			if (!filtered) log('filter not loaded: the networks stay off');
		}
		let changed = false, waiting = 0;
		for (let l in lanes()) {
			if (known[l.id]) continue;
			// Never without the filter: this router's own pages would be open to these networks.
			let said = filtered ? ask(l) : 'filter';
			remember(l.id, said || 'blocked');
			if (!said) {
				waiting++;
				// A network on the air stays there at first: the Gateway may just be starting.
				if (next == PATIENCE && broadcast(l.id, false)) {
					changed = true;
					log(l.id + ': the Gateway does not answer, taken off the air until it does');
				}
				continue;
			}
			known[l.id] = true;
			changed = broadcast(l.id, said == 'ok') || changed;
			if (said == 'mixed') log(l.id + ': another router answers, a switch in between mixes the networks');
		}
		if (changed) {
			system('wifi reload');
			system('ucode /usr/libexec/flux/ap-revive.uc watch >/dev/null 2>&1 &');
		}
		if (!waiting) {
			if (readfile(WAKE) != null) continue;
			break;
		}
		let pause = WAITS[next < length(WAITS) ? next : length(WAITS) - 1];
		next++;
		for (let s = pause; s > 0 && readfile(WAKE) == null; s--) sleep(1000);
	}
	lock.close();
	return true;
}

function up() {
	writefile(WAKE, '1');
	while (readfile(WAKE) != null && look()); // again when a call came between the last look and the end
}

function status() {
	let all = {};
	try { all = json(readfile(STATE) || '{}'); } catch (e) {}
	return join(' ', map(lanes(), (l) => l.id + ':' + (all[l.id] || 'checking')));
}

switch (ARGV[0]) {
case 'apply': {
	let p = null;
	try { p = json(stdin.read('all')); } catch (e) {}
	if (type(p?.nets) != 'array') { print('0\n'); break; } // a Gateway that knows nothing of this
	print(apply(filter(map(p.nets, valid), (n) => n != null)) ? '1\n' : '0\n');
	break;
}
case 'up': up(); break;
case 'rules': exit(rules() ? 0 : 1);
case 'drop': {
	let was = length(lanes());
	apply([]);
	rules();
	unlink(STATE);
	print(was ? '1\n' : '0\n');
	break;
}
case 'status': print(status() + '\n'); break;
default:
	print('usage: ap-nets.uc apply|up|rules|drop|status\n');
	exit(64);
}
