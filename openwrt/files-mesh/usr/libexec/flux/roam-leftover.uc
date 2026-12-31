#!/usr/bin/ucode
// Flux: a device that walks through the house finds no leftovers of itself (/etc/init.d/flux-roam).
//
// 1. The registration at the router it left (HW-158).
// A device does not sign off when it walks away, and hostapd keeps it for minutes. On networks with protected management
// frames (WPA3, WPA2/WPA3) hostapd also keeps it when the device comes back and signs in, so that nobody can throw a
// device out with a forged frame. The answer then waits for a device that counts as asleep: it comes 200 ms late and the
// return is refused. Measured 2026-12-31: 6 of 6 walks refused with an old registration, 18 of 18 fast without one.
//
// Nothing goes over the network for this: the device shows up behind another port of the bridge (the new access point
// announces it), the kernel says so, and when the device has been silent here since, hostapd forgets it.
// One look is not enough (HW-166): two access points on one channel, and the radio of the device still confirms a last
// frame of the one it left. That counts as a sign of life here, and the registration stayed: 2 of 26 walks 2026-12-31.
//
// 2. The announcement (HW-158). Devices of a guest network are kept apart by isolated bridge ports, and the Gateway's port
// to the access points is one of them: the announcement of a device that comes back to the Gateway never leaves it. Flux
// sends the same frame out itself.
//
// 3. The way in the switch (HW-162). The switch chip knows one way per address, whatever the network. A device that was
// "behind the cable" and now joins Guest or IoT here (another bridge) keeps that way for five minutes, and the chip
// throws away every answer to it: no address, no internet. Measured 2026-12-31: 5 of 5 joins failed, 3 of 3 worked at once
// after the old way was removed. The kernel only passes fixed entries on to the chip, so the old one is replaced by a
// fixed one, and that one deleted.
'use strict';

import * as ubus from 'ubus';
import * as uloop from 'uloop';
import * as rtnl from 'rtnl';
import * as nl80211 from 'nl80211';
import { access, lsdir, readfile, readlink } from 'fs';

const LOOK = +(getenv('FLUX_LEFTOVER_LOOK') || 1000);  // ms until the look
const SILENT = LOOK - 100;                             // ms without a frame here; the event comes a moment after the walk
const LOOKS = 6;                                       // so often, LOOK apart, while it still seems to be heard here
const BACK = 5000;                                     // here again this soon: it had not left
const ALONE = 10 * 60 * 1000;                          // then it is left alone for this long
const MAX = 512;                                       // addresses kept in memory
const STATIONS = getenv('FLUX_LEFTOVER_STATIONS');     // for the container check: { "<device> <address>": <ms silent> }
const WIFI = getenv('FLUX_LEFTOVER_WIFI');             // for the container check: names that count as Wi-Fi, by spaces
const AF_BRIDGE = 7, NUD_NOARP = 0x40, NUD_PERMANENT = 0x80, NTF_MASTER = 0x04, RTNLGRP_NEIGH = 3;
const FIXED = NUD_NOARP | NUD_PERMANENT;               // entries somebody made on purpose, and the bridge's own
const NET = '/sys/class/net/';
const HERE_NOW = '0006' + '0001af810100';              // what the kernel sends for a new device (IEEE 802.2 XID)

uloop.init();
let conn = ubus.connect();
if (!conn) exit(1); // procd starts it again

let moved = {}; // address -> { dev, at, looks }: seen behind this port, to be looked at
let gone = {};  // address -> { dev, at }: forgotten here
let alone = {}; // address -> until
let timer;

function now() {
	let t = clock(true);
	return t[0] * 1000 + int(t[1] / 1000000);
}

const isWifi = (dev) => WIFI ? index(split(WIFI, ' '), dev) >= 0 : access(NET + dev + '/phy80211');
const isolated = (dev) => trim(readfile(NET + dev + '/brport/isolated') || '') == '1';
function bridgeOf(dev) {
	let to = readlink(NET + dev + '/master');
	return to ? substr(to, rindex(to, '/') + 1) : null;
}

// Part 3: nothing but the bridge this device is in now may know a way to it.
function forgetElsewhere(mac, bridge) {
	if (length(filter(lsdir(NET) || [], (d) => access(NET + d + '/bridge'))) < 2) return;
	const c = rtnl.const;
	let old = {}, keep = {};
	for (let e in rtnl.request(c.RTM_GETNEIGH, c.NLM_F_DUMP, { family: AF_BRIDGE }) || []) {
		if (type(e.lladdr) != 'string' || lc(e.lladdr) != mac || type(e.dev) != 'string') continue;
		let there = bridgeOf(e.dev); // entries of the chip name no bridge themselves
		if (!there || there == bridge || isWifi(e.dev)) continue;
		if (e.state & FIXED) keep[e.dev] = true; else old[e.dev] = true;
	}
	for (let dev in old) {
		if (keep[dev]) continue;
		let entry = { family: AF_BRIDGE, dev, lladdr: mac, flags: NTF_MASTER, state: NUD_NOARP };
		if (rtnl.request(c.RTM_NEWNEIGH, c.NLM_F_CREATE | c.NLM_F_REPLACE, entry) === false) continue;
		let done = false;
		for (let i = 0; i < 5 && !done; i++) done = rtnl.request(c.RTM_DELNEIGH, 0, entry) !== false;
		if (!done) warn(`the way to ${mac} behind ${dev} is still there: ${rtnl.error()}\n`);
	}
}

// Part 2: only from one isolated port to another, and only over a VLAN (the lane to the access points).
let socket;
try { socket = require('socket'); } catch (e) { warn('no ucode-mod-socket: the access points do not hear of returning guests\n'); }
function announce(mac, dev, bridge) {
	if (!socket || !isolated(dev) || !match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/)) return;
	for (let port in lsdir(NET + bridge + '/brif') || []) {
		if (port == dev || isWifi(port) || !isolated(port) || index(readfile(NET + port + '/uevent') || '', 'DEVTYPE=vlan') < 0) continue;
		let s = socket.create(socket.AF_PACKET, socket.SOCK_RAW, 0);
		if (!s) continue;
		s.send(hexdec('ffffffffffff' + replace(mac, /:/g, '') + HERE_NOW), 0, { family: socket.AF_PACKET, interface: port, protocol: 0, address: 'ff:ff:ff:ff:ff:ff' });
		s.close();
	}
}

function silentFor(dev, mac) {
	if (STATIONS) return json(readfile(STATIONS) || '{}')[dev + ' ' + mac];
	let s = nl80211.request(nl80211.const.NL80211_CMD_GET_STATION, 0, { dev, mac });
	return s?.sta_info?.inactive_time;
}

function look() {
	let t = now(), due = {}, next = 0;
	for (let mac, m in moved) {
		if (t - m.at >= LOOK) {
			due[mac] = m;
			delete moved[mac];
		} else if (!next || m.at + LOOK - t < next) next = m.at + LOOK - t;
	}
	if (next) timer.set(next);
	if (!length(due)) return;
	for (let path in conn.list()) {
		if (index(path, 'hostapd.') != 0) continue;
		let dev = substr(path, length('hostapd.'));
		let clients = conn.call(path, 'get_clients')?.clients;
		if (type(clients) != 'object') continue;
		for (let mac, c in clients) {
			let m = due[mac];
			// Another router linked over Wi-Fi (wds) may be reachable over the cable too: never touched.
			if (!m || m.dev == dev || !c.assoc || !c.mfp || c.wds || alone[mac] > t) continue;
			let silent = silentFor(dev, mac);
			if (type(silent) != 'int') continue;
			if (silent < SILENT) {
				// When it really sends from here again, the bridge says so and this entry is replaced.
				let looks = (m.looks || 0) + 1;
				if (looks < LOOKS) moved[mac] = { dev: m.dev, at: t, looks };
				continue;
			}
			// It is told on the air of this access point, where it does not listen any more.
			conn.call(path, 'del_client', { addr: mac, reason: 8, deauth: false, ban_time: 0 });
			gone[mac] = { dev, at: t };
		}
	}
	if (length(moved) && timer.remaining() < 0) timer.set(LOOK);
}
timer = uloop.timer(LOOK, look);

// Memory stays small, also when something floods the network with made-up addresses.
function tidy(t) {
	if (length(moved) >= MAX) moved = {};
	for (let mac, g in gone) if (t - g.at > BACK) delete gone[mac];
	for (let mac, until in alone) if (until < t) delete alone[mac];
}

const listener = rtnl.listener((ev) => {
	let m = ev.msg;
	if (m?.family != AF_BRIDGE || type(m.lladdr) != 'string' || type(m.dev) != 'string' || (m.state & FIXED)) return;
	let mac = lc(m.lladdr), t = now();
	tidy(t);
	// Back at once at the access point it was removed from: it only seemed to have left (its own frames came back on
	// another way, for example). Not again for a while.
	if (gone[mac]?.dev == m.dev && t - gone[mac].at <= BACK) alone[mac] = t + ALONE;
	moved[mac] = { dev: m.dev, at: t };
	if (type(m.master) == 'string' && isWifi(m.dev)) {
		forgetElsewhere(mac, m.master);
		announce(mac, m.dev, m.master);
	}
	if (timer.remaining() < 0) timer.set(LOOK);
}, [ rtnl.const.RTM_NEWNEIGH ], [ RTNLGRP_NEIGH ]);
if (!listener) {
	warn('no messages about the bridge: ' + rtnl.error() + '\n');
	exit(1);
}

uloop.run();
uloop.done();
