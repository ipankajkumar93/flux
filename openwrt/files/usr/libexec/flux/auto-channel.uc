#!/usr/bin/ucode
// Flux automatic Wi-Fi channel (Channel Scanner > Automatic channel).
// Cron runs it every 15 minutes (`# flux-autochan`). It reads how busy each radio's own channel is from
// the radio's counters (`iwinfo survey`: no scan, nobody is disturbed). Only when a channel stays busy
// for an hour does it scan, at most once a day, and remember a clearly better channel.
//   flux.autochan.mode   off      does nothing
//                        suggest  (default, also when unset) Flux shows the better channel
//                        auto     moves there between 03:00 and 05:00, at most once a day per radio
// Never moved: a radio that also runs a Wi-Fi client, mesh or WDS link (both ends share one channel).
// Measurements live in RAM only (/tmp/flux-autochan.json); flash is written only when a channel moves.
// The rules for candidates and scores are the ones of src/lib/channelPick.ts (shared test cases:
// tests/fixtures/channel-pick.json, run here with `auto-channel.uc pick`).
import { readfile, writefile, rename, unlink, popen, stdin, glob, stat } from 'fs';
import { cursor } from 'uci';

const SYSNET = getenv('FLUX_SYSNET') || '/sys/class/net';

const STATE_PATH = getenv('FLUX_AC_STATE') || '/tmp/flux-autochan.json';
const UCI_DIR = getenv('FLUX_AC_UCI') || '/etc/config';
const UCI_SAVE = getenv('FLUX_AC_UCI_SAVE') || '/tmp/.uci';
const SNAPSHOT_GLOB = getenv('FLUX_AC_SNAPSHOT') || '/var/run/rpcd/snapshot*/*';
const JITTER = getenv('FLUX_AC_JITTER') != '0';
const STEP = +(getenv('FLUX_AC_STEP') || 3); // seconds between two looks at a restarted radio

const BUSY = 50;                // % of the time the channel is taken by others
const NEED = 4;                 // measurements in a row (about an hour)
const GAP = 40 * 60;            // a longer pause breaks the row
const DAY = 86400;
const AVOID = 7 * DAY;          // do not go back to a channel left this recently
const BETTER = 0.6;             // a better channel has at most this share of the neighbours' weight ...
const QUIET = 40;               // ... or hardly any neighbours at all
const LESS_BUSY = 20;           // and was measured this much less busy during the scan
const MIN_ACTIVE = 30;          // ms on a channel for its measurement to count
const NIGHT_FROM = 3, NIGHT_TO = 5;
const APPLYING = 600;           // s; an apply waiting for Keep is never older than this

const isName = (s) => type(s) == 'string' && match(s, /^[A-Za-z0-9._-]{1,32}$/) != null;
const dist = (a, b) => a > b ? a - b : b - a; // ucode has no abs() without the math module
const yes = (v) => v === true || v == '1';

function sh(cmd) {
	let p = popen(cmd, 'r');
	if (!p) return null;
	let txt = p.read('all');
	p.close();
	try { return json(txt); } catch (e) { return null; }
}
const say = (msg) => system(['logger', '-t', 'flux-autochan', msg], 5000);

// ---- Candidates and scores (keep equal to src/lib/channelPick.ts) --------------------------------

function widthMhz(htmode) {
	let m = match('' + (htmode || ''), /([0-9]+)/);
	return m ? (+m[1] || 20) : 20;
}
// First channel of the block a radio of this width uses; -1 = not a channel Flux chooses there.
function blockStart(band, ch, width) {
	if (band == '24') return ch;
	let n = max(1, int(width / 20)) * 4;
	let base = band == '6' ? 1 : (ch >= 149 ? 149 : (ch >= 100 ? 100 : 36));
	if (ch < base || (ch - base) % 4) return -1;
	return base + int((ch - base) / n) * n;
}
function blockChannels(band, ch, width) {
	if (band == '24') return [ch];
	let from = blockStart(band, ch, width), out = [];
	if (from < 0) return out;
	for (let i = 0; i < max(1, int(width / 20)); i++) push(out, from + i * 4);
	return out;
}
// Channels worth moving to: 1/6/11, one per block on 5 GHz without radar channels, PSC on 6 GHz.
function candidates(band, width, legal, country) {
	let want = [];
	if (band == '24') want = [1, 6, 11];
	else if (band == '5') want = country ? [36, 40, 44, 48, 149, 153, 157, 161] : [36, 40, 44, 48];
	else if (band == '6') for (let c = 5; c <= 229; c += 16) push(want, c);
	let out = [], seen = {};
	for (let c in want) {
		let block = blockChannels(band, c, width);
		if (!length(block) || seen[block[0]]) continue;
		// Low 5 GHz blocks end at 48 (radar from 52), the upper one at 161.
		let last = block[length(block) - 1];
		if (band == '5' && ((c <= 48 && last > 48) || (c >= 149 && last > 161))) continue;
		if (length(filter(block, (b) => index(legal, b) < 0))) continue;
		seen[block[0]] = true;
		push(out, c);
	}
	return out;
}
// How much the neighbours weigh on this channel. Own mesh networks count twice: spread them out.
function weight(band, ch, width, near, own) {
	let sum = 0, block = blockChannels(band, ch, width);
	for (let n in near) {
		let c = +n.channel, sig = +n.signal, part = 0;
		if (!c) continue;
		if (band == '24') part = dist(c, ch) * 5 <= (width > 20 ? 10 + (width - 20) / 2 : 10) ? 1 : 0;
		else if (index(block, c) >= 0) part = 1;
		else if (width < 80 && blockStart(band, c, 80) == blockStart(band, ch, 80)) part = 0.5;
		if (!part) continue;
		sum += part * max(5, 100 + (sig < 0 ? sig : -90)) * (index(own, n.ssid) >= 0 ? 2 : 1);
	}
	return sum;
}
// q: {band,width,current,legal,country,near,own,load,sample:{ch:busy},avoid:[ch]} -> {ch,weight,now} or null
function pick(q) {
	let now = weight(q.band, q.current, q.width, q.near, q.own);
	let mine = blockStart(q.band, q.current, q.width), best = null;
	for (let c in candidates(q.band, q.width, q.legal, q.country)) {
		if (blockStart(q.band, c, q.width) == mine || index(q.avoid || [], c) >= 0) continue;
		let w = weight(q.band, c, q.width, q.near, q.own);
		if (w >= now || w > max(now * BETTER, QUIET)) continue;
		if (q.sample) {
			let hot = 0;
			for (let b in blockChannels(q.band, c, q.width)) hot = max(hot, +(q.sample['' + b] || 0));
			if (hot > q.load - LESS_BUSY) continue;
		}
		if (!best || w < best.weight) best = { ch: c, weight: w, now: now };
	}
	return best;
}

if (ARGV[0] == 'pick') {
	print(sprintf('%J\n', pick(json(stdin.read('all')))));
	exit(0);
}

// ---- Reading the router --------------------------------------------------------------------------

const now = +(getenv('FLUX_AC_NOW') || time());
const clock = localtime(now);
const today = sprintf('%04d-%02d-%02d', clock.year, clock.mon, clock.mday);

const ask = (method, dev) => sh(`ubus -t 30 call iwinfo ${method} '{"device":"${dev}"}' 2>/dev/null`);

function bandOf(mhz) {
	return mhz >= 5925 ? '6' : (mhz >= 4900 ? '5' : (mhz >= 2400 && mhz < 2500 ? '24' : ''));
}
function mhzToChannel(mhz) {
	if (mhz == 2484) return 14;
	if (mhz < 2500) return int((mhz - 2407) / 5);
	return mhz >= 5950 ? int((mhz - 5950) / 5) : int((mhz - 5000) / 5);
}
function survey(dev) {
	let out = {};
	for (let r in (ask('survey', dev)?.results || [])) if (r.mhz) out['' + r.mhz] = r;
	return out;
}
// Share of the time between two readings the channel was taken by others (own sending left out), in %.
function busyBetween(a, b, least) {
	if (!b) return null;
	let d = (k) => +(b[k] || 0) - +(a?.[k] || 0);
	let active = d('active_time'), busy = d('busy_time'), tx = d('tx_time');
	// Counters started again (radio restart): the new values stand on their own.
	if (active < 0 || busy < 0 || tx < 0) { active = +b.active_time; busy = +b.busy_time; tx = +(b.tx_time || 0); }
	if (!(active >= least)) return null;
	return min(100, max(0, int((busy - tx) * 100 / active)));
}

// Flux's own links between routers hold the channel only while another router is connected through them.
function idleLink(i) {
	if (substr('' + (i.section || ''), 0, 8) != 'flux_bh_' || !match('' + (i.ifname || ''), /^[A-Za-z0-9._-]{1,32}$/)) return false;
	if (i.config?.mode == 'sta') return trim(readfile(SYSNET + '/' + i.ifname + '/operstate') || '') != 'up';
	return !length(glob(SYSNET + '/' + i.ifname + '.sta*') || []);
}

// Why this radio must keep its channel: 'uplink' (its own Wi-Fi client), 'backhaul' (WDS/mesh), or ''.
function fixedReason(ifaces) {
	let why = '';
	for (let i in ifaces) {
		if (idleLink(i)) continue;
		let c = i.config || {}, mode = c.mode || 'ap';
		if (mode == 'sta' && !yes(c.wds)) return 'uplink';
		if (mode != 'ap' || yes(c.wds) || +(c.multi_ap || 0) > 0) why = 'backhaul';
	}
	return why;
}

function neighbours(dev) {
	let r = ask('scan', dev);
	if (type(r?.results) != 'array') return null;
	return map(r.results, (n) => ({ ssid: '' + (n.ssid || ''), channel: +(n.channel || 0), signal: +(n.signal || 0) }));
}

// rpcd leaves its snapshot files behind after every apply (seen on 25.12.7), so only fresh ones mean that
// a change may still be waiting for Keep.
const applying = () => length(filter(glob(SNAPSHOT_GLOB) || [], (f) => time() - (stat(f)?.mtime || 0) < APPLYING)) > 0;

function moveRadio(radio, dev, ch) {
	let c = cursor(UCI_DIR, UCI_SAVE);
	// Someone is in the middle of a change: leave it alone, the next run tries again.
	if (length(c.changes('wireless') || {}) || applying()) return 'busy';
	let old = c.get('wireless', radio, 'channel');
	if (c.get('wireless', radio) != 'wifi-device') return 'failed';
	let write = (v) => {
		let w = cursor(UCI_DIR, UCI_SAVE);
		if (v == null) w.delete('wireless', radio, 'channel'); else w.set('wireless', radio, 'channel', '' + v);
		if (!w.commit('wireless')) return false;
		system(['wifi', 'reload'], 30000);
		return true;
	};
	if (!write(ch)) return 'failed';
	for (let i = 0; i < 20; i++) {
		system(['sleep', '' + STEP]);
		if (+(ask('info', dev)?.channel || 0) == ch) return 'ok';
	}
	write(old);
	return 'failed';
}

// ---- One run -------------------------------------------------------------------------------------

let mode = cursor(UCI_DIR, UCI_SAVE).get('flux', 'autochan', 'mode') || 'suggest';
if (mode != 'suggest' && mode != 'auto') {
	unlink(STATE_PATH);
	exit(0);
}

let prev = {};
try { prev = json(readfile(STATE_PATH) || '{}')?.radios || {}; } catch (e) {}
let state = { v: 1, checked: now, radios: {} };
function save() {
	if (writefile(STATE_PATH + '.tmp', sprintf('%J\n', state)) != null) rename(STATE_PATH + '.tmp', STATE_PATH);
}

let status = sh('ubus -t 10 call network.wireless status 2>/dev/null') || {};
let own = [];
for (let r in values(status)) for (let i in (r?.interfaces || [])) if (i.config?.ssid) push(own, i.config.ssid);

let toMove = [];
const due = (s) => mode == 'auto' && !s.fixed && s.better && now - s.better.at < DAY && s.night != today &&
	clock.hour >= NIGHT_FROM && clock.hour < NIGHT_TO;
for (let radio, r in status) {
	if (!isName(radio) || !r?.up || yes(r.config?.disabled)) continue;
	let ifaces = filter(r.interfaces || [], (i) => isName(i.ifname));
	let ap = filter(ifaces, (i) => (i.config?.mode || 'ap') == 'ap')[0];
	if (!ap) continue;
	let dev = ap.ifname, info = ask('info', dev), mhz = +(info?.frequency || 0), band = bandOf(mhz);
	let old = prev[radio] || {};
	if (!band) {
		// Off the air (Wi-Fi schedule): keep what is known; moving also works then, the reload brings it up.
		if (!old.band) continue;
		state.radios[radio] = old;
		if (due(old)) push(toMove, { radio, dev, s: old, look: () => false });
		continue;
	}
	let s = {
		band, dev, channel: +info.channel, width: widthMhz(info.htmode || r.config?.htmode), fixed: fixedReason(ifaces),
		samples: old.samples || [], busy: null, scanned: old.scanned || 0, left: old.left || {}
	};
	if (old.moved) s.moved = old.moved;
	if (old.night) s.night = old.night;
	if (old.none && now - old.none < DAY) s.none = old.none; // looked, nothing clearly better
	for (let ch, at in s.left) if (now - at > AVOID) delete s.left[ch];

	let seen = survey(dev), cur = seen['' + mhz];
	let same = old.last && old.last.mhz == mhz && now - old.last.at <= GAP && now > old.last.at;
	if (!same) s.samples = [];
	s.busy = same ? busyBetween(old.last, cur, 1000) : null;
	if (cur) s.last = { at: now, mhz, active_time: cur.active_time, busy_time: cur.busy_time, tx_time: cur.tx_time };
	if (s.busy != null) push(s.samples, s.busy);
	while (length(s.samples) > NEED) shift(s.samples);
	state.radios[radio] = s;

	// A suggestion counts for a day, and only while the radio is on the channel it was made for.
	if (old.better && old.better.from == s.channel && now - old.better.at < DAY) s.better = old.better;
	if (s.fixed) { delete s.better; continue; }

	let congested = length(s.samples) >= NEED && !length(filter(s.samples, (b) => b < BUSY));
	let q = { band, width: s.width, current: s.channel, own, country: !!info.country && info.country != '00' };
	let look = (final) => {
		let near = neighbours(dev);
		if (!near) return false;
		q.near = near;
		q.legal = map(filter(ask('freqlist', dev)?.results || [], (f) => !yes(f.restricted) && index(f.flags || [], 'no_ir') < 0 && bandOf(+f.mhz) == band), (f) => +f.channel);
		q.avoid = map(keys(s.left), (c) => +c);
		if (!final) {
			let load = 0, after = survey(dev);
			for (let b in s.samples) load += b;
			q.load = load / length(s.samples);
			q.sample = {};
			for (let m, x in after) {
				let b = bandOf(+m) == band ? busyBetween(seen[m], x, MIN_ACTIVE) : null;
				if (b != null) q.sample['' + mhzToChannel(+m)] = b;
			}
		} else {
			delete q.sample;
		}
		return true;
	};
	if (congested && now - s.scanned >= DAY && look(false)) {
		s.scanned = now;
		let p = pick(q);
		let load = int(q.load);
		delete s.none;
		if (p) s.better = { from: s.channel, ch: p.ch, at: now, load };
		else { delete s.better; s.none = now; }
	}
	if (due(s)) push(toMove, { radio, dev, s, look, q });
}
save();

// Routers of one mesh must not all jump to the same free channel: each has its own quarter of an hour
// and looks again just before it moves, so it sees where the others went.
if (length(toMove)) {
	let id = trim(readfile('/sys/class/net/' + toMove[0].dev + '/address') || ''), h = 0;
	for (let i = 0; i < length(id); i++) h = (h * 31 + ord(id, i)) % 100003;
	let slot = (clock.hour - NIGHT_FROM) * 4 + int(clock.min / 15);
	if (JITTER && slot < h % 8) exit(0);
	if (JITTER) system(['sleep', '' + (int(h / 8) % 420)]);
	for (let m in toMove) {
		let s = m.s, want = s.better.ch;
		if (m.look(true)) want = pick(m.q)?.ch;
		if (!want) {
			s.night = today;
			delete s.better;
			save();
			continue;
		}
		let from = s.channel, res = moveRadio(m.radio, m.dev, want);
		if (res == 'busy') continue;
		s.night = today;
		s.moved = { from, to: want, at: now, ok: res == 'ok' };
		s.left['' + (res == 'ok' ? from : want)] = now;
		if (res == 'ok') s.channel = want;
		s.samples = [];
		delete s.better;
		delete s.last;
		say(res == 'ok' ? `${m.radio}: channel ${from} stayed busy, moved to ${want}` : `${m.radio}: channel ${want} did not start, back on ${from}`);
		save();
	}
}
exit(0);
