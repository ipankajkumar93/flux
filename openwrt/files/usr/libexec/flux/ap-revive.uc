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
//   ap-revive.uc check    → {"dark":["radio1"]}
//   ap-revive.uc revive   → restarts the dark radios now → {"revived":["radio1"]}
//   ap-revive.uc watch    → dark twice, 8 s apart, then revive (for background use after a reload: flux.mesh, and
//                           every change of the wireless settings, see /etc/init.d/flux-fw)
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

function restart(radios) {
	if (length(radios)) writefile(STAMP, '' + uptime());
	for (let r in radios) {
		if (DRY_RUN) continue;
		system(['logger', '-t', 'flux', `HW-30: ${r} AP left off the air after a Wi-Fi reload; restarting the radio`], 5000);
		system(['ubus', 'call', 'network.wireless', 'down', sprintf('%J', { device: r })], 15000);
		system(['ubus', 'call', 'network.wireless', 'up', sprintf('%J', { device: r })], 15000);
	}
	return radios;
}

let mode = ARGV[0] || 'check';
if (mode == 'check') {
	print(sprintf('%J\n', { dark: darkRadios() }));
} else if (mode == 'revive') {
	print(sprintf('%J\n', { revived: restart(darkRadios()) }));
} else if (mode == 'watch') {
	let wait = +(getenv('FLUX_AP_REVIVE_WAIT') ?? '8');
	system(['sleep', '' + wait]);
	let first = darkRadios();
	if (length(first)) {
		system(['sleep', '' + wait]);
		let still = filter(darkRadios(), (r) => index(first, r) >= 0);
		let last = +(readfile(STAMP) ?? '-100');
		print(sprintf('%J\n', { revived: uptime() - last < 20 ? [] : restart(still) }));
	} else {
		print('{"revived":[]}\n');
	}
} else {
	print('{"error":"usage: ap-revive.uc check|revive|watch"}\n');
	exit(1);
}
