#!/usr/bin/ucode
// Flux HW-30: bring back an access point that OpenWrt 25.12.7 leaves off the air.
//
// VERIFIED on 25.12.7 (plain `uci set wireless.<5 GHz ap>.ieee80211r=0; wifi reload`, no Flux): on a
// radio that runs a Wi-Fi client (STA, e.g. the Gateway's uplink) next to an AP, an SSID-level change
// makes hostapd reload the BSS in place and the AP stays NO-CARRIER (hostapd still says ENABLED).
// `network.wireless down` + `up` for that radio brings it back in ~6 s with the uplink online; `up`
// alone does nothing (VERIFIED). The browser cannot do this itself: over /ubus every network.wireless
// method answers INVALID_ARGUMENT (VERIFIED), so Flux calls this through rpcd (flux.monitor revive_ap)
// and flux.mesh runs it after its own Wi-Fi reloads.
//
// Dark = the AP interface is administratively up (IFF_UP) but has no carrier. An AP taken down on
// purpose (Wi-Fi schedule: `ip link set down`) is not up and is never touched; radios without a STA
// are never touched either.
//
// HW-157, the other fault looked for here: an access point whose fast roaming (802.11r) no longer works. When the
// network service restarts, netifd makes the bridges again, but an access point whose settings did not change is only
// put into the new one. hostapd goes on listening for the other routers' questions for roaming keys on the bridge that
// is gone (VERIFIED on 25.12.7: its packet socket has interface -1; the other router waits 4 s for the key and gives
// up, the device is without a network for 13 to 15 s). Such an access point is OLDER than its bridge (ifindex counts
// up). A restart of the radio makes both new.
//
//   ap-revive.uc check    → {"dark":["radio1"],"deaf":["radio0"]}
//   ap-revive.uc revive   → restarts the dark radios now → {"revived":["radio1"]}
//   ap-revive.uc watch    → dark twice, 8 s apart, then revive (for background use after a reload: flux.mesh, and
//                           every change of the wireless settings, see /etc/init.d/flux-fw); deaf ones too
//   ap-revive.uc settle   → the same, but goes on looking for 40 s: after an interface came up, the Wi-Fi may still be on
//                           its way (/etc/hotplug.d/iface/96-flux-ap-roaming)
// The page and a watch may both see the same dark radio: a watch leaves one alone that was restarted under 20 s ago.
import { readfile, writefile, popen } from 'fs';

const SYSNET = getenv('FLUX_SYSNET') || '/sys/class/net';
const DRY_RUN = getenv('FLUX_AP_REVIVE_DRY') == '1';
const STAMP = getenv('FLUX_AP_REVIVE_STAMP') || '/tmp/flux-ap-revive';
const uptime = () => +split(readfile('/proc/uptime') || '0', ' ')[0];

function wirelessStatus() {
	// Test hook: read a saved `network.wireless status` reply instead of ubus.
	let fixture = getenv('FLUX_WIFI_STATUS_FILE');
	if (fixture) {
		try { return json(readfile(fixture) || '{}') || {}; } catch (e) { return {}; }
	}
	let p = popen('ubus call network.wireless status 2>/dev/null', 'r');
	if (!p) return {};
	let txt = p.read('all');
	p.close();
	try { return json(txt || '{}') || {}; } catch (e) { return {}; }
}

const safeName = (s) => type(s) == 'string' && match(s, /^[a-zA-Z0-9._-]{1,32}$/) != null;

function isUp(ifname) {
	let f = readfile(SYSNET + '/' + ifname + '/flags');
	return f != null && (hex(trim(f)) & 1) == 1;
}
function hasCarrier(ifname) {
	let c = readfile(SYSNET + '/' + ifname + '/carrier');
	return c == null ? null : trim(c) == '1';
}

function darkRadios() {
	let w = wirelessStatus(), out = [];
	for (let radio, r in w) {
		if (!safeName(radio) || type(r) != 'object' || r.disabled === true || type(r.interfaces) != 'array') continue;
		let sta = false, dark = false;
		for (let i in r.interfaces) {
			if (type(i) != 'object' || !safeName(i.ifname)) continue;
			let mode = (type(i.config) == 'object' && i.config.mode) ? i.config.mode : 'ap';
			if (mode == 'sta') sta = true;
			else if (mode == 'ap' && isUp(i.ifname) && hasCarrier(i.ifname) === false) dark = true;
		}
		if (sta && dark) push(out, radio);
	}
	return out;
}

const ifindex = (path) => +trim(readfile(`${SYSNET}/${path}/ifindex`) || '0');

// Radios with an access point that does fast roaming and is older than the bridge it is in.
function deafRadios() {
	let out = [];
	for (let radio, r in wirelessStatus()) {
		if (!safeName(radio) || type(r) != 'object' || r.disabled === true || type(r.interfaces) != 'array') continue;
		for (let i in r.interfaces) {
			if (type(i) != 'object' || !safeName(i.ifname) || type(i.config) != 'object') continue;
			let ft = i.config.ieee80211r;
			if ((i.config.mode || 'ap') != 'ap' || !(ft === true || ft == '1') || !isUp(i.ifname)) continue;
			let own = ifindex(i.ifname), bridge = ifindex(i.ifname + '/master');
			if (own > 0 && bridge > own) { push(out, radio); break; }
		}
	}
	return out;
}

// Never in a circle: a radio is restarted for this at most 3 times in 10 minutes.
function mayRestartDeaf() {
	let path = STAMP + '-roaming', t = uptime();
	let times = filter(map(split(trim(readfile(path) || ''), ' '), (x) => +x), (x) => x > 0 && x <= t && t - x < 600);
	if (length(times) >= 3) return false;
	push(times, t);
	writefile(path, join(' ', times));
	return true;
}

function restart(radios, deaf) {
	if (length(radios)) writefile(STAMP, '' + uptime());
	for (let r in radios) {
		if (DRY_RUN) continue;
		let why = deaf && index(deaf, r) >= 0
			? `HW-157: fast roaming of ${r} lost its network bridge; restarting the radio`
			: `HW-30: ${r} AP left off the air after a Wi-Fi reload; restarting the radio`;
		system(['logger', '-t', 'flux', why], 5000);
		system(['ubus', 'call', 'network.wireless', 'down', sprintf('%J', { device: r })], 15000);
		system(['ubus', 'call', 'network.wireless', 'up', sprintf('%J', { device: r })], 15000);
	}
	return radios;
}

let mode = ARGV[0] || 'check';
if (mode == 'check') {
	print(sprintf('%J\n', { dark: darkRadios(), deaf: deafRadios() }));
} else if (mode == 'revive') {
	print(sprintf('%J\n', { revived: restart(darkRadios()) }));
} else if (mode == 'watch' || mode == 'settle') {
	let wait = +(getenv('FLUX_AP_REVIVE_WAIT') ?? '8'), looks = mode == 'settle' ? 5 : 2, before = [], done = [];
	for (let n = 0; n < looks; n++) {
		system(['sleep', '' + wait]);
		let deaf = deafRadios(), dark = darkRadios();
		let now = [ ...dark, ...filter(deaf, (r) => index(dark, r) < 0) ];
		if (mode == 'watch' && !length(now)) break;
		let still = filter(now, (r) => index(before, r) >= 0);
		before = now;
		if (!length(still)) continue;
		let last = +(readfile(STAMP) ?? '-100');
		if (uptime() - last < 20) break;
		// Off the air comes first; the limit is for roaming only.
		if (!length(filter(still, (r) => index(dark, r) >= 0)) && !mayRestartDeaf()) break;
		done = restart(still, deaf);
		// A radio with a Wi-Fi client may come back without its access point (HW-30): look once more.
		if (length(filter(still, (r) => index(deaf, r) >= 0))) {
			system(['sleep', '' + 3 * wait]);
			let off = darkRadios();
			system(['sleep', '' + wait]);
			restart(filter(darkRadios(), (r) => index(off, r) >= 0));
		}
		break;
	}
	print(sprintf('%J\n', { revived: done }));
} else {
	print('{"error":"usage: ap-revive.uc check|revive|watch|settle"}\n');
	exit(1);
}
