// Flux wireless backhaul: the decisions, without any router access (scripts/test/backhaul-checks.sh runs
// scripts/test/backhaul-rules.uc against them). backhaul.uc measures and carries them out.
//
// Every router announces in the beacons of its hidden backhaul networks how it reaches the Gateway:
// how many wireless hops, over which routers, how fast, and how busy its channel is. An access point
// without a cable picks the parent with the best speed all the way to the Gateway, not the loudest one.

export const HOP_NONE = 255;       // announced while a router has no way to the Gateway
export const MAX_HOPS = 2;         // wireless hops to the Gateway
const VERSION = 1;
const OUI = '\x02\x46\x58';        // locally administered, so it collides with no vendor
const TYPE = 1;

const BETTER = 1.3;                // another parent must promise this much more ...
const BETTER_LOOKS = 3;            // ... in this many looks in a row
const SETTLE = 300;                // s after a switch before a merely better parent counts
const LOOK_EVERY = 60;             // s between looks at the own channel (short, nobody notices)
const FULL_EVERY = 900;            // s between looks at every channel, only while the link is poor
const POOR = 150;                  // Mbit/s to the Gateway
const LOST_TICKS = 2;              // not connected
const WEAK_TICKS = 3;              // below WEAK_DBM
const GATEWAY_TICKS = 3;           // connected, but the Gateway does not answer
const WEAK_DBM = -84;
const USABLE_SNR = 10;             // a parent below this is not worth trying
const CONNECT_LIMIT = 20;          // s to get connected
const HUNT_EVERY = 10;             // s between looks while without a link
const HUNT_IDLE = 60;              // the same while a cable carries the traffic
const RETRY_SOFT = 20;             // s without anything else before a recently lost parent is tried again
const GIVE_UP = 60;                // s before the other band gets its turn
const BACK_TO_5 = 300;             // s between looks for a 5 GHz parent while on 2.4 GHz
const BACK_FIRST = 60;             // ... the first one: often 5 GHz was only restarting
const BACK_LOOKS = 2;
const BACK_SNR = 15;
const SOFT = 60, HARD = 600;       // s a parent is left out after a loss / when it proved unstable
const FLAPS = 3, FLAP_SPAN = 600;

// ---- Announcement --------------------------------------------------------------------------------

function macBytes(mac) { return hexdec(replace(mac, /:/g, '')); }
function bytesMac(s) {
	let h = hexenc(s), out = [];
	for (let i = 0; i < 12; i += 2) push(out, substr(h, i, 2));
	return join(':', out);
}
export function isMac(s) { return type(s) == 'string' && match(s, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/) != null; };

// {mesh: 6 hex digits, hop, band24, path: Mbit/s, busy: %, id: mac, via: [mac...]} -> hex of the whole element
export function encode(a) {
	let via = slice(a.via || [], 0, MAX_HOPS + 1);
	let path = max(0, min(65535, int(a.path || 0)));
	let body = OUI + chr(TYPE, VERSION) + hexdec(a.mesh) +
		chr(a.hop, a.band24 ? 1 : 0, path >> 8, path & 255, max(0, min(100, int(a.busy || 0)))) +
		macBytes(a.id) + chr(length(via)) + join('', map(via, macBytes));
	return sprintf('dd%02x', length(body)) + hexenc(body);
};
// The content of one vendor element (without its two header bytes) -> announcement, or null.
// It arrives over the air from anyone: every length and value is checked.
export function decode(s) {
	if (type(s) != 'string' || length(s) < 20 || substr(s, 0, 3) != OUI) return null;
	let b = (i) => ord(s, i);
	if (b(3) != TYPE || b(4) != VERSION) return null;
	let n = b(19);
	if (n > MAX_HOPS + 1 || length(s) < 20 + 6 * n) return null;
	let hop = b(8), busy = b(12), via = [];
	if ((hop > MAX_HOPS && hop != HOP_NONE) || busy > 100) return null;
	for (let i = 0; i < n; i++) push(via, bytesMac(substr(s, 20 + 6 * i, 6)));
	return {
		mesh: hexenc(substr(s, 5, 3)), hop, band24: (b(9) & 1) == 1, path: b(10) * 256 + b(11), busy,
		id: bytesMac(substr(s, 13, 6)), via
	};
};

// ---- Speed ---------------------------------------------------------------------------------------

const MCS = [[2, 6.5], [5, 13], [9, 19.5], [11, 26], [15, 39], [18, 52], [20, 58.5], [25, 65], [29, 78], [31, 86.7]];
// Link speed (Mbit/s) to expect at this signal-to-noise ratio (measured over 20 MHz).
export function linkRate(snr, width, streams) {
	let w = width >= 160 ? [9, 9] : (width >= 80 ? [6, 4.5] : (width >= 40 ? [3, 2.1] : [0, 1]));
	let rate = 0;
	for (let m in MCS) if (snr - w[0] >= m[0]) rate = m[1];
	return rate * w[1] * (streams || 2);
};
// Speed to the Gateway over a link of `rate` to a parent that announces `a`. On one channel both hops
// share the air, so the times add up; over two bands the slower part decides.
export function pathRate(rate, a, band, busy) {
	let free = (100 - min(95, max(+(busy || 0), a.busy))) / 100.0, link = rate * free;
	if (link <= 0) return 0;
	if (a.hop == 0) return a.path > 0 ? min(link, a.path) : link;
	if (a.path <= 0) return 0;
	return (a.band24 == (band == '24')) ? 1.0 / (1.0 / link + 1.0 / a.path) : min(link, a.path);
};

// ---- Choosing ------------------------------------------------------------------------------------

// Why a router cannot be the parent; '' = it can. me: {id, mesh, cableSide: {mac: true}}
export function refuse(c, me) {
	if (!c.a || c.a.mesh != me.mesh) return 'mesh';
	if (c.a.id == me.id) return 'self';
	if (c.a.hop == HOP_NONE) return 'no way to the Gateway';
	if (c.a.hop >= MAX_HOPS) return 'too far';
	if (index(c.a.via, me.id) >= 0) return 'below this router';
	// It hangs on this router's own cable: its way to the Gateway would be this router.
	if (me.cableSide?.[c.a.id]) return 'on the same cable';
	if (c.snr < USABLE_SNR) return 'too weak';
	return '';
};
// Best first. Every candidate gets its expected speed to the Gateway in .path.
export function rank(cands, me, band) {
	let ok = [];
	for (let c in cands) {
		if (c.band != band || refuse(c, me)) continue;
		c.path = pathRate(linkRate(c.snr, c.width, c.streams), c.a, band, me.busy?.[band]);
		if (c.path > 0) push(ok, c);
	}
	return sort(ok, (a, b) => b.path != a.path ? (b.path > a.path ? 1 : -1) : (a.a.hop - b.a.hop || (a.bssid < b.bssid ? -1 : 1)));
};

export function start(now, bands) {
	return { phase: 'hunting', band: bands[0], bands, since: now, from: now, scanned: 0, bad: {}, drops: [], switched: 0, log: [] };
};
// what: connected | lost | weak | gateway | refused | faster | back5 | try24 | try5 (texts: src/lib/backhaul.ts)
function note(st, now, what) {
	push(st.log, { at: now, what });
	while (length(st.log) > 20) shift(st.log);
}
function hunt(st, now) {
	st.phase = 'hunting';
	st.since = now;
	st.scanned = 0;
	delete st.parent;
	delete st.better;
}
function leave(st, now, why, out) {
	let p = st.parent;
	st.drops = filter(st.drops, (t) => now - t < FLAP_SPAN);
	push(st.drops, now);
	let hard = why != 'lost' || length(st.drops) >= FLAPS;
	if (p) st.bad[p.bssid] = { until: now + (hard ? HARD : SOFT), hard };
	note(st, now, why);
	push(out, { release: st.band });
	hunt(st, now);
	st.from = now;
}
function connect(st, now, c, out) {
	if (c.band != st.band) push(out, { release: st.band });
	st.phase = 'connecting';
	st.since = now;
	st.band = c.band;
	st.parent = { bssid: c.bssid, id: c.a.id, freq: c.freq };
	st.lost = st.weak = st.mute = 0;
	delete st.better;
	push(out, { connect: { band: c.band, bssid: c.bssid, freq: c.freq } });
}

// One tick. o: {now, me, cable, gateway: true|false|null, link: {band: {up, bssid, signal, path}},
// cands: [...] or null, looked: band of the look the candidates come from}. Changes st, returns the actions:
// {scan: {band, full}}, {connect: {band, bssid, freq}}, {release: band}.
export function step(st, o) {
	let now = o.now, out = [];
	for (let b, x in st.bad) if (x.until <= now) delete st.bad[b];
	let good = (band, soft) => filter(rank(o.cands || [], o.me, band), (c) => !st.bad[c.bssid] || (soft && !st.bad[c.bssid].hard));
	let l = o.link?.[st.band] || {};

	if (st.phase == 'connecting') {
		if (l.up && l.bssid == st.parent.bssid) {
			st.phase = 'linked';
			st.since = st.switched = st.scanned = now;
			st.full = now;
			st.look5 = now - BACK_TO_5 + BACK_FIRST;
			note(st, now, 'connected');
		} else if (now - st.since > CONNECT_LIMIT) {
			leave(st, now, 'refused', out);
		}
		return out;
	}

	if (st.phase == 'linked') {
		st.lost = l.up && l.bssid == st.parent.bssid ? 0 : st.lost + 1;
		st.weak = l.up && l.signal < WEAK_DBM ? st.weak + 1 : 0;
		st.mute = o.gateway === false && !o.cable ? st.mute + 1 : 0;
		let why = st.lost >= LOST_TICKS ? 'lost' : (st.weak >= WEAK_TICKS ? 'weak' : (st.mute >= GATEWAY_TICKS ? 'gateway' : ''));
		if (why) {
			leave(st, now, why, out);
			push(out, { scan: { band: st.band, full: true } });
			st.scanned = now;
			return out;
		}
		if (o.cands && o.looked == st.band) {
			let top = good(st.band, false)[0], cur = l.path || 0;
			if (top && top.bssid != st.parent.bssid && top.path > cur * BETTER && now - st.switched >= SETTLE) {
				st.better = { bssid: top.bssid, looks: (st.better?.bssid == top.bssid ? st.better.looks : 0) + 1 };
				if (st.better.looks >= BETTER_LOOKS) {
					note(st, now, 'faster');
					connect(st, now, top, out);
					return out;
				}
			} else {
				delete st.better;
			}
		}
		// 2.4 GHz is the last resort: go back as soon as a 5 GHz parent is there again.
		if (st.band == '24' && index(st.bands, '5') >= 0) {
			if (o.cands && o.looked == '5') {
				let top = good('5', false)[0];
				st.back = top && top.snr >= BACK_SNR && top.path > (l.path || 0) ? (st.back || 0) + 1 : 0;
				if (st.back >= BACK_LOOKS) {
					st.back = 0;
					note(st, now, 'back5');
					connect(st, now, top, out);
					return out;
				}
			}
			if (now - st.look5 >= (st.back ? 30 : BACK_TO_5)) {
				st.look5 = now;
				push(out, { scan: { band: '5', full: true } });
				return out;
			}
		}
		if (now - st.scanned >= LOOK_EVERY) {
			let full = (l.path || 0) < POOR && now - st.full >= FULL_EVERY;
			if (full) st.full = now;
			st.scanned = now;
			push(out, { scan: { band: st.band, full } });
		}
		return out;
	}

	// Hunting. Its own network stays on the air meanwhile: the link is only switched on for a parent that is there.
	if (o.cands && o.looked == st.band) {
		let top = good(st.band, false)[0] || (now - st.since >= RETRY_SOFT ? good(st.band, true)[0] : null);
		if (top) {
			connect(st, now, top, out);
			return out;
		}
	}
	if (now - st.since >= GIVE_UP && length(st.bands) > 1) {
		push(out, { release: st.band });
		let next = st.bands[(index(st.bands, st.band) + 1) % length(st.bands)];
		note(st, now, next == '24' ? 'try24' : 'try5');
		st.band = next;
		hunt(st, now);
	}
	if (now - st.scanned >= (o.cable && now - st.from > 120 ? HUNT_IDLE : HUNT_EVERY)) {
		st.scanned = now;
		push(out, { scan: { band: st.band, full: true } });
	}
	return out;
};
