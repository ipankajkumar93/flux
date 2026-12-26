#!/usr/bin/ucode
// Flux wireless backhaul (/etc/init.d/flux-backhaul). Runs on every router of the mesh that has the hidden
// backhaul networks in /etc/config/wireless:
//   flux_bh_ap / flux_bh_ap2     5 GHz / 2.4 GHz access point other routers may connect to
//   flux_bh_sta / flux_bh_sta2   the link of an access point without a cable (2.4 GHz only as last resort)
// It announces this router's way to the Gateway in the beacons of the first two and, with the last two,
// picks the parent (backhaul-rules.uc). The choice lives in wpa_supplicant's memory: UCI stays as it is.
// ubus object flux.backhaul: status, test.
import { readfile, writefile, glob, access, unlink } from 'fs';
import { cursor } from 'uci';
import { sha256 } from 'digest';
import * as ubus from 'ubus';
import * as uloop from 'uloop';
import * as nl from 'nl80211';
import * as R from './backhaul-rules.uc';

const TICK = 5000;               // ms
const SECTIONS = { flux_bh_ap: ['ap', '5'], flux_bh_ap2: ['ap', '24'], flux_bh_sta: ['sta', '5'], flux_bh_sta2: ['sta', '24'] };
const ANNOUNCE_EVERY = 30;       // s; hostapd forgets the element when Wi-Fi restarts
const TEST_LIMIT = 50;           // s the cable may stay switched off for the test
const TEST_ANSWERS = 5;          // answers in a row that make it a pass
const NET = '/sys/class/net/';
const TESTING = '/tmp/flux-backhaul.test'; // exists while the cable port is switched off
const WAY = '/tmp/flux-backhaul.way'; // for flux.mesh: how the Gateway is reached

const mono = () => clock(true)[0];
const isDev = (s) => type(s) == 'string' && match(s, /^[A-Za-z0-9._-]{1,15}$/) != null;
const isIp = (s) => type(s) == 'string' && match(s, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/) != null;
const dist = (a, b) => a > b ? a - b : b - a; // ucode has no abs() without the math module
const word = (path) => trim(readfile(path) || '');

uloop.init();
let conn = ubus.connect(null, 10);
if (!conn) exit(1);

let ifs = { ap: {}, sta: {} };   // band -> {ifname, radio, width}
let mesh = '', ssid = '', bridge = '', self = '', gatewayIp = '', role = '';
let st = null, link = {}, want = {}, seen = {}, gateway = null, cable = '', busy = {}, counters = {};
let look = null, looked = null, announced = {}, test = null, testTimer = null, ticks = 0, steeringIsOurs = false;

// ---- Reading the router --------------------------------------------------------------------------

function widthOf(htmode) {
	let m = match('' + (htmode || ''), /([0-9]+)/);
	return m ? +m[1] : 20;
}
function readRouter() {
	let c = cursor(), found = { ap: {}, sta: {} };
	role = c.get('flux', 'mesh', 'role') || 'standalone';
	gatewayIp = c.get('flux', 'mesh', 'gateway_ip') || c.get('network', 'lan', 'gateway') || '';
	let lan = conn.call('network.interface.lan', 'status'), dev = lan?.l3_device || '';
	if (isDev(dev) && !access(NET + dev + '/bridge')) dev = replace(dev, /\.[0-9]+$/, '');
	bridge = isDev(dev) && access(NET + dev + '/bridge') ? dev : '';
	self = bridge ? lc(word(NET + bridge + '/address')) : '';
	let others = {};
	for (let radio, r in (conn.call('network.wireless', 'status') || {})) {
		for (let i in (r?.interfaces || [])) {
			let s = SECTIONS[i.section];
			if (!s) {
				if ((i.config?.mode || 'ap') == 'ap' && i.config?.ssid) others['' + i.config.ssid] = true;
				continue;
			}
			ssid = i.config?.ssid || ssid;
			if (isDev(i.ifname) && access(NET + i.ifname)) found[s[0]][s[1]] = { ifname: i.ifname, width: widthOf(r.config?.htmode) };
		}
	}
	mesh = substr(sha256('flux-backhaul:' + ssid), 0, 6);
	ifs = found;
	return keys(others);
}

const wpa = (band, cmd) => {
	let i = ifs.sta[band];
	return i ? conn.call('wpa_supplicant.' + i.ifname, 'control', { command: cmd })?.result : null;
};
// The number of the network in wpa_supplicant: 0 at first, one higher after every Wi-Fi restart.
function netId(band) {
	let l = split(trim(wpa(band, 'LIST_NETWORKS') || ''), '\n'), m = match(l[length(l) - 1] || '', /^([0-9]+)\t/);
	return m ? m[1] : null;
}
function pairs(txt) {
	let out = {};
	for (let l in split(txt || '', '\n')) {
		let kv = split(l, '=', 2);
		if (length(kv) == 2) out[kv[0]] = kv[1];
	}
	return out;
}

// dBm; the usual value when the radio does not measure it.
function noise(band) {
	let n = counters[band]?.noise;
	return n && n > -120 && n < -60 ? n : -92;
}

// What this radio heard, from the kernel's list (no transmission): our own networks with an announcement.
function heard(band, dev) {
	let out = [];
	for (let r in (nl.request(nl.const.NL80211_CMD_GET_SCAN, nl.const.NLM_F_DUMP, { dev }) || [])) {
		let b = r.bss, a = null, width = 20, streams = 1;
		if (!b?.bssid || !b.frequency || (b.frequency < 3000) != (band == '24')) continue;
		// A probe answer carries no announcement change; the beacon is what the parent says now.
		for (let ie in [...(b.information_elements || []), ...(b.beacon_ies || [])]) {
			let d = ie.data;
			if (type(d) != 'string') continue;
			if (ie.type == 221) a = R.decode(d) || a;
			else if (ie.type == 61 && (ord(d, 1) & 3) && width < 40) width = 40;
			else if (ie.type == 192 && ord(d, 0) > 0) width = ord(d, 2) > 0 && dist(ord(d, 2), ord(d, 1)) == 8 ? 160 : 80;
			else if (ie.type == 45) streams = max(1, (ord(d, 3) ? 1 : 0) + (ord(d, 4) ? 1 : 0) + (ord(d, 5) ? 1 : 0) + (ord(d, 6) ? 1 : 0));
		}
		if (!a || a.mesh != mesh) continue;
		let signal = int((b.signal_mbm || -10000) / 100);
		// The kernel lists a hidden network twice (with and without its name): the fresher entry counts.
		let twin = filter(out, (x) => x.bssid == lc(b.bssid))[0];
		if (twin && twin.age <= (b.seen_ms_ago || 0)) continue;
		out = filter(out, (x) => x !== twin);
		push(out, {
			bssid: lc(b.bssid), band, freq: b.frequency, signal, snr: signal - noise(band), age: b.seen_ms_ago || 0,
			width: min(width, ifs.sta[band]?.width || 20), streams: min(streams, 4), a
		});
	}
	return out;
}

// How busy the channel is with others, smoothed over about a minute.
function measure(band) {
	let i = ifs.ap[band] || ifs.sta[band];
	if (!i) return;
	let mhz = +(conn.call('iwinfo', 'info', { device: i.ifname })?.frequency || 0);
	let r = filter(conn.call('iwinfo', 'survey', { device: i.ifname })?.results || [], (x) => x.mhz == mhz)[0];
	if (!mhz || !r) return;
	let old = counters[band], n = +(r.noise || 0);
	counters[band] = { mhz, noise: n > 0 ? n - 256 : n, active: +r.active_time, taken: +r.busy_time - +(r.tx_time || 0) };
	if (!old || old.mhz != mhz) { busy[band] ??= 0; return; }
	let active = counters[band].active - old.active, taken = counters[band].taken - old.taken;
	if (active < 500 || taken < 0) return;
	busy[band] = int(0.7 * (busy[band] || 0) + 0.3 * min(100, taken * 100 / active));
}

// Where the bridge has learned the addresses: mac -> interface.
function learned() {
	let raw = bridge ? readfile(NET + bridge + '/brforward') : null, port = {}, out = {};
	if (!raw) return out;
	for (let p in glob(NET + bridge + '/brif/*')) {
		let name = replace(p, /^.*\//, '');
		port[hex(replace(word(NET + name + '/brport/port_no'), /^0x/, ''))] = name;
	}
	for (let i = 0; i + 16 <= length(raw); i += 16) {
		if (ord(raw, i + 7)) continue; // its own addresses
		let mac = [];
		for (let k = 0; k < 6; k++) push(mac, sprintf('%02x', ord(raw, i + k)));
		out[join(':', mac)] = port[ord(raw, i + 6) + 256 * ord(raw, i + 12)] || '';
	}
	return out;
}
const wireless = (dev) => access(NET + dev + '/phy80211');

function checkGateway() {
	let from = learned(), mac = '';
	if (role == 'controller' || !isIp(gatewayIp)) {
		gateway = role == 'controller';
		cable = '';
		return {};
	}
	gateway = system(['ping', '-c', '1', '-W', '1', '-q', gatewayIp], 3000) == 0;
	// A new link carries nothing until the loop protection opens its port: no verdict before that.
	let opening = st && ifs.sta[st.band] ? word(NET + ifs.sta[st.band].ifname + '/brport/state') : '';
	if (!gateway && (opening == '1' || opening == '2')) gateway = null;
	for (let l in split(readfile('/proc/net/arp') || '', '\n')) {
		let c = split(trim(l), /[ \t]+/);
		if (c[0] == gatewayIp && c[3] != '00:00:00:00:00:00') mac = lc(c[3] || '');
	}
	let port = from[mac] || '';
	cable = gateway && port && !wireless(port) ? port : '';
	// Routers behind this one's own cable must not become its parent, unless the Gateway is there too.
	let side = {};
	if (!cable) for (let m, p in from) if (p && !wireless(p)) side[m] = true;
	return side;
}

// ---- Acting --------------------------------------------------------------------------------------

function attach(band) {
	let w = want[band], id = ifs.sta[band] ? netId(band) : null;
	if (id == null) return;
	if (!w) {
		wpa(band, 'DISABLE_NETWORK ' + id);
		return;
	}
	wpa(band, `SET_NETWORK ${id} bssid ${w.bssid}`);
	wpa(band, `SET_NETWORK ${id} scan_freq ${w.freq}`);
	wpa(band, 'ENABLE_NETWORK ' + id);
	wpa(band, 'REASSOCIATE');
}
// Wi-Fi was restarted (settings changed): wpa_supplicant is back at what UCI says, any parent, always on.
function keepPinned(band) {
	if (!ifs.sta[band]) return;
	let s = pairs(wpa(band, 'STATUS')), w = want[band];
	let pin = lc(trim(wpa(band, `GET_NETWORK ${netId(band)} bssid`) || ''));
	if (w && pin != w.bssid) attach(band);
	else if (!w && index(['INACTIVE', 'DISCONNECTED', 'INTERFACE_DISABLED'], s.wpa_state) < 0) attach(band);
	link[band] = { up: s.wpa_state == 'COMPLETED', bssid: lc(s.bssid || '') };
}
function readLink(band) {
	let l = link[band];
	if (!l?.up) return;
	let p = pairs(wpa(band, 'SIGNAL_POLL'));
	l.speed = int(p.LINKSPEED || 0);
	l.freq = +p.FREQUENCY;
	let c = filter(heard(band, ifs.sta[band].ifname), (x) => x.bssid == l.bssid)[0];
	// Some radios answer 0 until they have measured (seen on mt798x): then the last scan counts.
	l.signal = filter([+p.AVG_RSSI, +p.RSSI], (x) => x < 0)[0] ?? c?.signal;
	if (!c || l.signal == null) return;
	l.parent = c.a;
	l.snr = l.signal - noise(band);
	let rate = R.linkRate(l.snr, c.width, c.streams), dev = ifs.sta[band].ifname;
	// The radio's own choice counts only while it carries traffic; an idle link rests at a low rate.
	let sent = +word(NET + dev + '/statistics/tx_packets');
	if (l.speed > 0 && seen[band] != null && sent - seen[band] > 200) rate = min(rate, l.speed);
	seen[band] = sent;
	l.path = R.pathRate(rate, c.a, band, busy[band]);
}

function scan(band, full) {
	let i = ifs.sta[band];
	if (!i) return [];
	let req = { dev: i.ifname, scan_ssids: [ssid] };
	if (!full && link[band]?.freq) req.scan_frequencies = [link[band].freq];
	else {
		let f = filter(conn.call('iwinfo', 'freqlist', { device: i.ifname })?.results || [], (x) => !x.restricted && (+x.mhz < 3000) == (band == '24') && +x.mhz < 5925);
		if (length(f)) req.scan_frequencies = map(f, (x) => +x.mhz);
	}
	if (nl.request(nl.const.NL80211_CMD_TRIGGER_SCAN, 0, req) === false) return null;
	nl.waitfor([nl.const.NL80211_CMD_NEW_SCAN_RESULTS, nl.const.NL80211_CMD_SCAN_ABORTED], 12000);
	return filter(heard(band, i.ifname), (c) => c.age < 15000);
}

// This router's way to the Gateway, as others see it.
function way() {
	let l = st ? link[st.band] : null;
	if (role == 'controller') return { hop: 0, path: 0, via: [] };
	if (cable) return { hop: 0, path: max(0, +word(NET + cable + '/speed') || 0), via: [] };
	if (st?.phase == 'linked' && gateway && l?.parent && l.parent.hop < R.MAX_HOPS)
		return { hop: l.parent.hop + 1, path: max(1, int(l.path || 0)), via: [l.parent.id, ...l.parent.via], band24: st.band == '24' };
	return { hop: R.HOP_NONE, path: 0, via: [] };
}
function announce() {
	if (!R.isMac(self)) return;
	let w = way(), kind = w.hop > 0 && w.hop != R.HOP_NONE ? 'wireless' : 'wired';
	if (word(WAY) != kind) writefile(WAY, kind + '\n');
	for (let band, i in ifs.ap) {
		let old = announced[band], b = busy[band] || 0;
		// Small changes are not worth a new beacon.
		let near = old && old.ifname == i.ifname && old.hop == w.hop && join(',', old.via) == join(',', w.via) &&
			dist(old.path, w.path) * 5 <= old.path && dist(old.busy, b) < 10;
		if (near && mono() - old.at < ANNOUNCE_EVERY) continue;
		let a = near ? old : { ...w, busy: b, ifname: i.ifname };
		conn.call('hostapd.' + i.ifname, 'set_vendor_elements', { vendor_elements: R.encode({ ...a, mesh, id: self }) });
		announced[band] = { ...a, at: mono() };
	}
}

// usteer moves phones between routers; it must leave the links between routers alone.
function shieldFromSteering(names) {
	let cfg = conn.call('usteer', 'get_config');
	if (!cfg || !length(names)) return;
	let has = sort([...(cfg.ssid_list || [])]), need = sort([...names]);
	if (length(has) && index(has, ssid) < 0 && !steeringIsOurs) return; // the owner's own list
	steeringIsOurs = true;
	if (join('\n', has) != join('\n', need)) conn.call('usteer', 'update_config', { ssid_list: need });
}

// ---- The cable test: does everything still work without the cable? ---------------------------------
// Switches off the port the Gateway is on, waits for the wireless link to take over, switches it on again.

function endTest(ok, why) {
	system(['ip', 'link', 'set', 'dev', test.port, 'up'], 3000);
	unlink(TESTING);
	test.running = false;
	test.ok = ok;
	test.why = why;
	test.took = int(mono() - test.began);
	if (testTimer) testTimer.cancel();
	testTimer = null;
}
function testStep() {
	// Answers count only while the cable is really off.
	if (word(NET + test.port + '/carrier') == '1') return endTest(false, 'cable');
	let ok = system(['ping', '-c', '1', '-W', '1', '-q', gatewayIp], 3000) == 0;
	test.answers = ok ? test.answers + 1 : 0;
	if (test.answers >= TEST_ANSWERS) return endTest(true, '');
	if (mono() - test.began > TEST_LIMIT) return endTest(false, 'noAnswer');
	testTimer.set(1500);
}
function startTest() {
	if (test?.running) return { ok: false, why: 'running' };
	if (!ifs.sta['5'] && !ifs.sta['24']) return { ok: false, why: 'noLink' };
	if (!cable || !isDev(cable)) return { ok: false, why: 'noCable' };
	if (st?.phase != 'linked') return { ok: false, why: 'notConnected' };
	test = { running: true, port: cable, began: mono(), answers: 0 };
	// Even if this service dies in the middle, the port comes back. Only for this test, not for a later one.
	let token = '' + int(test.began);
	if (!writefile(TESTING, token)) {
		test = null;
		return { ok: false, why: 'cable' };
	}
	system(`( sleep ${TEST_LIMIT + 20}; [ "$(cat ${TESTING} 2>/dev/null)" = ${token} ] && ip link set dev ${cable} up && rm -f ${TESTING} ) >/dev/null 2>&1 &`);
	// The answer to this request leaves over the cable: give it a moment first.
	testTimer = uloop.timer(1500, () => {
		system(['ip', 'link', 'set', 'dev', test.port, 'down'], 3000);
		testTimer = uloop.timer(2500, testStep);
	});
	return { ok: true };
}

// ---- One round -----------------------------------------------------------------------------------

function act(actions) {
	for (let a in actions) {
		if (a.release) {
			want[a.release] = null;
			attach(a.release);
		}
		if (a.connect) {
			want[a.connect.band] = a.connect;
			attach(a.connect.band);
		}
		if (a.scan) look = a.scan;
	}
}
const bands = () => filter(['5', '24'], (b) => ifs.sta[b]);

// Keep a link that is already there and good (this service was restarted); else start looking.
function begin() {
	let list = bands(), now = mono();
	// `cable` is known only once the loop protection has opened the port.
	let plugged = length(filter(glob(NET + bridge + '/brif/*'), (p) => {
		let dev = replace(p, /^.*\//, '');
		return !wireless(dev) && word(NET + dev + '/carrier') == '1';
	})) > 0;
	st = length(list) ? R.start(now, list) : null;
	for (let band in list) {
		readLink(band);
		let l = link[band];
		// Often 2.4 GHz connects first by itself. With a cable plugged in there is time for 5 GHz.
		if (band == '24' && plugged && index(list, '5') >= 0) continue;
		if (st.phase == 'linked' || !l?.up || !l.parent || l.parent.hop >= R.MAX_HOPS || index(l.parent.via, self) >= 0) continue;
		st.phase = 'linked';
		st.band = band;
		st.parent = { bssid: l.bssid, id: l.parent.id, freq: l.freq };
		st.lost = st.weak = st.mute = 0;
		st.switched = st.scanned = st.full = now;
		st.look5 = now - 240; // on 2.4 GHz: look for 5 GHz in a minute
		want[band] = { band, bssid: l.bssid, freq: l.freq };
	}
	for (let band in list) if (!want[band] || want[band].bssid != link[band]?.bssid) attach(band);
}

function round() {
	let names = ticks % 6 == 0 || !length(ifs.ap) ? readRouter() : null;
	if (names) shieldFromSteering(names);
	let list = bands();
	if (ticks % 2 == 0) for (let b in ['5', '24']) measure(b);
	for (let b in list) {
		// The wired way is preferred: of two ports with the same way to the Gateway, STP closes this one.
		let port = NET + ifs.sta[b].ifname + '/brport/';
		if (access(port + 'priority') && word(port + 'priority') != '60') writefile(port + 'priority', '60');
		if (access(port + 'path_cost') && word(port + 'path_cost') != '2000') writefile(port + 'path_cost', '2000');
	}
	let side = checkGateway();
	// Set up or removed while running (the init script restarts on that; a radio may also come up late).
	if (join(' ', list) != join(' ', st?.bands || [])) {
		for (let b in list) keepPinned(b);
		begin();
	}
	for (let b in list) {
		keepPinned(b);
		readLink(b);
	}
	if (st) {
		let cands = null;
		looked = null;
		if (look) {
			cands = scan(look.band, look.full);
			looked = cands ? look.band : null;
			look = null;
			if (cands) seen.cands = cands;
		}
		act(R.step(st, { now: mono(), me: { id: self, mesh, cableSide: side, busy }, cable: !!cable, gateway, link, cands, looked }));
	}
	announce();
	ticks++;
}

let timer;
timer = uloop.timer(500, () => {
	try {
		round();
	} catch (e) {
		// A router busy restarting its Wi-Fi answers with gaps: the next round reads everything again.
		ticks = 0;
		system(['logger', '-t', 'flux-backhaul', '' + e], 2000);
	}
	timer.set(TICK);
});

// Every web request carries its session in the arguments; ubus refuses an argument that is not named here.
const WEB = { ubus_rpc_session: '' };
conn.publish('flux.backhaul', {
	status: {
		call: (req) => {
			let l = st ? link[st.band] : null, now = mono(), at = time(), w = way();
			let children = 0;
			for (let b, i in ifs.ap) children += length(glob(NET + i.ifname + '.sta*'));
			req.reply({
				role, id: self, wireless: !!st, cable: !!cable, hop: w.hop, path: w.path, children,
				link: st ? {
					phase: st.phase, band: st.band, since: int(now - st.since), connected: !!l?.up,
					parent: st.parent?.id || '', signal: l?.signal ?? null, snr: l?.snr ?? null, speed: l?.speed ?? null,
					path: int(l?.path || 0), hop: l?.parent ? l.parent.hop + 1 : null
				} : null,
				parents: map(seen.cands || [], (c) => ({
					id: c.a.id, band: c.band, signal: c.signal, snr: c.snr, hop: c.a.hop, busy: c.a.busy, path: int(c.path || 0),
					refused: R.refuse(c, { id: self, mesh, cableSide: {} })
				})),
				log: map(st?.log || [], (e) => ({ at: int(at - (now - e.at)), what: e.what })),
				test: test ? { running: test.running, ok: test.ok ?? null, why: test.why || '', took: test.took ?? null } : null
			});
		}, args: WEB
	},
	test: { call: (req) => req.reply(startTest()), args: WEB }
});

uloop.run();
// Stopped: leave the links as they are, but the cable port must never stay off.
if (test?.running) endTest(false, 'stopped');
unlink(WAY);
uloop.done();
