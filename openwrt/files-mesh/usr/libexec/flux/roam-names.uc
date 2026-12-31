#!/usr/bin/ucode
// Flux: keep the roaming service's network names right, and its hands off IoT devices (/etc/init.d/flux-roam).
//
// usteer (2026.12.16, OpenWrt 25.12.7) reads the SSID of an access point once, when hostapd registers it on ubus.
// An access point that starts later - its radio also joins another Wi-Fi for internet, or first listens for radar
// (DFS) - has no SSID yet at that moment, so usteer keeps an empty name until it is restarted: it neither tells the
// other routers about this network nor moves devices on it. Seen on hardware 2026-12-26 after every radio restart.
//
// Asleep until hostapd or usteer registers something. Then it waits for the access point to run and restarts
// usteer if the name is missing. It changes no settings.
//
// usteer moves and disconnects devices on every network unless it has a list of names (ssid_list). IoT devices stay
// where they are and many handle neither, and the links between routers must never be moved, so with either of them on
// this router usteer gets the names of the other networks. Only at run time: nothing is left behind without Flux.
'use strict';

import * as ubus from 'ubus';
import * as uloop from 'uloop';
import { cursor } from 'uci';
import { access, readfile } from 'fs';

const SETTLE = 3000;                 // usteer connects to a new access point first
const EVERY = 5000;                  // while an access point has not started yet
const WAIT_MAX = 15 * 60;            // a DFS radio may listen for 10 minutes before it starts
const TRIES = 3, WINDOW = 10 * 60;   // restarts of usteer at most
const HOPELESS = 6;                  // restarts in a row that did not help: only a new access point starts it again
const NET = getenv('FLUX_SYSNET') || '/sys/class/net';

uloop.init();
let conn = ubus.connect();
if (!conn) exit(1); // procd starts it again

let restarts = [];
let inVain = 0;
let since = 0;
let seen = false; // missing at the last look too: usteer fills its list a moment after it (re)starts
let timer;

const log = (msg) => system(['logger', '-t', 'flux-roam', msg], 2000);
const now = () => clock(true)[0];

// hostapd says ENABLED for an access point that a Wi-Fi reload left off the air (HW-30, ap-revive.uc brings it back):
// usteer cannot get its name before it has a carrier, so a restart now would be one of the few wasted (HW-134).
function onAir(path) {
	let dev = NET + '/' + substr(path, length('hostapd.'));
	return !access(dev) || trim(readfile(dev + '/carrier') || '0') == '1';
}

// 'missing': an access point runs but usteer has no name for it; 'waiting': one has not started yet.
function look() {
	let state = 'ok';
	let nodes = conn.call('usteer', 'local_info');
	for (let path, node in nodes) {
		if (type(node) != 'object' || node.ssid !== '') continue;
		let ap = conn.call(path, 'get_status');
		if (!ap) continue; // gone again
		if (ap.status == 'ENABLED' && length(ap.ssid) && onAir(path)) return 'missing';
		state = 'waiting';
	}
	return state;
}

// IoT Wi-Fi of the Gateway, its copy on an access point (ap-nets.uc), and segments from the IoT and Cameras templates.
const LEFT_ALONE = /^(iot|flux_net_iot|seg_(iot|cameras)(_[0-9]+)?)$/;
// usteer takes an empty list as "every network". No Wi-Fi name is longer than 32 characters.
const NO_NETWORK = 'no network of this router is steered by Flux';

// The names usteer may work on; empty = all of them.
function steered() {
	let c = cursor(), names = {}, others = false;
	c.load('wireless');
	c.foreach('wireless', 'wifi-iface', (s) => {
		if (s.mode && s.mode != 'ap') return;
		let nets = type(s.network) == 'array' ? s.network : split('' + (s.network || ''), /[ \t]+/);
		if (index(s['.name'], 'flux_bh_') == 0 || length(filter(nets, (n) => match(n, LEFT_ALONE)))) others = true;
		else if (type(s.ssid) == 'string' && length(s.ssid)) names[s.ssid] = true;
	});
	if (!others) return [];
	return length(names) ? sort(keys(names)) : [NO_NETWORK];
}

function steer() {
	let own = false, c = cursor();
	c.load('usteer');
	c.foreach('usteer', 'usteer', (s) => { if (length(s.ssid_list)) own = true; });
	if (own) return; // the owner's own list
	let cfg = conn.call('usteer', 'get_config');
	if (type(cfg) != 'object') return;
	let want = steered();
	if (sprintf('%J', sort([...(cfg.ssid_list || [])])) == sprintf('%J', want)) return;
	// It empties the lists that are not sent along (2026.12.16).
	conn.call('usteer', 'update_config', {
		ssid_list: want,
		event_log_types: cfg.event_log_types || [],
		aggressiveness_mac_list: cfg.aggressiveness_mac_list || []
	});
}

function check() {
	let state = look(), t = now();
	if (state == 'waiting' && t - since < WAIT_MAX) {
		timer.set(EVERY);
		return;
	}
	if (state != 'missing') {
		seen = false;
		if (state == 'ok') inVain = 0;
		return;
	}
	if (!seen) {
		seen = true;
		timer.set(EVERY);
		return;
	}
	seen = false;
	restarts = filter(restarts, (r) => t - r < WINDOW);
	if (inVain >= HOPELESS) {
		log('the roaming service still has no name for a Wi-Fi network after ' + HOPELESS + ' restarts');
		return;
	}
	if (length(restarts) >= TRIES) {
		// Several Wi-Fi changes in a row: go on when the oldest restart is long enough ago.
		timer.set((WINDOW - (t - restarts[0]) + 1) * 1000);
		return;
	}
	push(restarts, t);
	inVain++;
	log('the roaming service missed the name of a Wi-Fi network that started late: restarting it');
	system(['/etc/init.d/usteer', 'restart'], 20000); // registers on ubus again -> checked again
}

timer = uloop.timer(SETTLE, () => { steer(); check(); });
since = now();

const listener = conn.listener('ubus.object.add', (ev, msg) => {
	let path = msg?.path;
	if (type(path) != 'string' || (path != 'usteer' && index(path, 'hostapd.') != 0)) return;
	since = now();
	if (path != 'usteer') inVain = 0;
	timer.set(SETTLE);
});

uloop.run();
uloop.done();
