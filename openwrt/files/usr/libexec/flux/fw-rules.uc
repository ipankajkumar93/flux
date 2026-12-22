#!/usr/bin/ucode
// Flux firewall include builder (U-TD7bw; extended by U-TD10 for People pause/bedtime).
// Reads COMMITTED /etc/config/flux directly so uncommitted staged edits never leak into the firewall,
// validates every value strictly, and atomically replaces `table inet flux` via `nft -f -`.
// Usage: fw-rules.uc [--print | --apply]
import { readfile, writefile, unlink, popen } from 'fs';

const mode = ARGV[0] == '--apply' ? 'apply' : 'print';
const cfgPath = getenv('FLUX_UCI_FILE') || '/etc/config/flux';
// Last --apply failure, read by the UI after a firewall reload (fw4 only logs include errors).
const ERR_PATH = '/tmp/flux-fw-rules.err';
// UTC offset the bedtime hours were compiled with (nft turns local times into UTC at load).
// /usr/libexec/flux/tz-watch rebuilds the rules when the router's offset no longer matches
// (DST change, timezone edit). Absent when no rule depends on the time of day.
const TZ_STATE = '/var/run/flux-fw-rules.tz';
let usesLocalHours = false;

function utcOffset() {
	let t = time();
	return timegm(localtime(t)) - t;
}

function fail(msg) {
	warn(`flux fw-rules: ${msg}\n`);
	writefile(ERR_PATH, substr(msg, 0, 512) + '\n');
	exit(1);
}

function parseWords(line) {
	let out = [];
	let cur = '';
	let inWord = false;
	let len = length(line);
	for (let i = 0; i < len; i++) {
		let c = substr(line, i, 1);
		if (c == '#' && !inWord) break;
		if (c == ' ' || c == '\t' || c == '\r') {
			if (inWord) { push(out, cur); cur = ''; inWord = false; }
			continue;
		}
		inWord = true;
		if (c == "'") {
			let rel = index(substr(line, i + 1), "'");
			if (rel < 0) return null;
			cur += substr(line, i + 1, rel);
			i = i + 1 + rel;
		} else if (c == '"') {
			let j = i + 1;
			let closed = false;
			for (; j < len; j++) {
				let ch = substr(line, j, 1);
				if (ch == '"') { closed = true; break; }
				if (ch == '\\' && j + 1 < len) { j++; ch = substr(line, j, 1); }
				cur += ch;
			}
			if (!closed) return null;
			i = j;
		} else if (c == '\\' && i + 1 < len) {
			i++;
			cur += substr(line, i, 1);
		} else {
			cur += c;
		}
	}
	if (inWord) push(out, cur);
	return out;
}

function parseUci(text) {
	let sections = [];
	let cur = null;
	for (let raw in split(text || '', '\n')) {
		let w = parseWords(trim(raw));
		if (!w || !length(w)) continue;
		let kw = w[0], a = w[1], b = w[2];
		if (kw == 'package') continue;
		if (kw == 'config' && a) {
			cur = { type: a, name: b || '', values: {} };
			push(sections, cur);
		} else if (kw == 'option' && a && cur) {
			cur.values[a] = b == null ? '' : b;
		} else if (kw == 'list' && a && cur) {
			if (type(cur.values[a]) != 'array') cur.values[a] = [];
			push(cur.values[a], b == null ? '' : b);
		}
	}
	return sections;
}

function isMac(s) {
	return type(s) == 'string' && match(s, /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/) != null;
}

function isIpv4(s) {
	if (type(s) != 'string' || !match(s, /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/)) return false;
	for (let part in split(s, '.')) {
		let n = int(part);
		if (n < 0 || n > 255) return false;
		if (length(part) > 1 && substr(part, 0, 1) == '0') return false;
	}
	return true;
}

function parseMbps(raw) {
	if (type(raw) != 'string' && type(raw) != 'int' && type(raw) != 'double') return null;
	let s = trim('' + raw);
	if (!match(s, /^[0-9]+(\.[0-9]+)?$/)) return null;
	let n = +s;
	if (n < 0.1 || n > 10000) return null;
	return n;
}

function roundHalfUp(x) {
	return int(x + 0.5);
}

function mbpsToNftLimit(mbps) {
	let kbps = roundHalfUp(mbps * 125);
	if (kbps < 1) kbps = 1;
	let burst = roundHalfUp(kbps * 0.1);
	if (burst < 16) burst = 16;
	return { kbps, burst };
}

const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAME = {
	mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday',
	thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday'
};
const DAY_NEXT = {
	mon: 'tue', tue: 'wed', wed: 'thu', thu: 'fri', fri: 'sat', sat: 'sun', sun: 'mon'
};

function isPersonId(s) {
	return type(s) == 'string' && match(s, /^[a-zA-Z0-9_]{1,48}$/) != null;
}

function isTimeHHMM(s) {
	return type(s) == 'string' && match(s, /^([01][0-9]|2[0-3]):[0-5][0-9]$/) != null;
}

function parseDays(raw) {
	// POSIX ERE in ucode treats \s inside [...] as literal 's'; use explicit whitespace.
	let list = type(raw) == 'array' ? raw : split(trim('' + (raw || '')), /[ \t\r\n,]+/);
	let seen = {};
	let out = [];
	for (let d in list) {
		let k = lc(trim('' + d));
		if (DAY_NAME[k] && !seen[k]) {
			seen[k] = true;
			push(out, k);
		}
	}
	return filter(DAY_ORDER, (d) => seen[d]);
}

// "07:00" -> "06:59:59": nft hour ranges include both ends, the bedtime end is exclusive.
function endExclusive(hhmm) {
	let t = int(substr(hhmm, 0, 2)) * 3600 + int(substr(hhmm, 3, 2)) * 60 - 1;
	return sprintf('%02d:%02d:%02d', t / 3600, (t % 3600) / 60, t % 60);
}

// Hour windows are always written as ranges, never as single >= / < comparisons: nft converts the
// local times to UTC, and only a range is turned inside out correctly when that conversion makes it
// cross midnight (a single bound would silently cover the wrong hours east or west of UTC).
function hourRangeExpr(from, toExclusiveEnd) {
	return `meta hour "${from}"-"${toExclusiveEnd}" `;
}

function daySetExpr(keys) {
	if (!length(keys) || length(keys) == 7) return '';
	return 'meta day { ' + join(', ', map(keys, (k) => `"${DAY_NAME[k]}"`)) + ' } ';
}

function buildPeopleRules(sections) {
	let personMacs = {};
	let personOrder = [];
	for (let sec in sections) {
		if (sec.type != 'person' || !isPersonId(sec.name)) continue;
		let rawMacs = type(sec.values.mac) == 'array' ? sec.values.mac : (sec.values.mac ? [sec.values.mac] : []);
		let seen = {};
		let macs = [];
		for (let m in rawMacs) {
			let ml = lc(trim('' + m));
			if (isMac(ml) && !seen[ml]) { seen[ml] = true; push(macs, ml); }
		}
		if (!length(macs)) continue;
		sort(macs);
		personMacs[sec.name] = macs;
		push(personOrder, sec.name);
	}
	sort(personOrder);

	let rules = [];
	let pauses = [];
	let bedtimes = [];
	for (let sec in sections) {
		if (sec.type == 'pause') {
			let pid = trim(sec.values.person || '');
			if (!personMacs[pid]) continue;
			let uRaw = trim('' + (sec.values.until || ''));
			if (uRaw != '' && !match(uRaw, /^[0-9]{1,12}$/)) continue;
			let until = uRaw == '' ? 0 : int(uRaw);
			// An expired pause is not rendered. With an unsynced clock (before 2024) it is kept:
			// `meta time` is checked per packet, so it lapses by itself once NTP sets the time.
			if (until > 0 && time() >= 1704067200 && until <= time()) continue;
			push(pauses, { pid, id: sec.name || '', until });
		} else if (sec.type == 'bedtime') {
			let pid = trim(sec.values.person || '');
			if (!personMacs[pid] || sec.values.enabled == '0') continue;
			let from = trim(sec.values.from || '');
			let to = trim(sec.values.to || '');
			if (!isTimeHHMM(from) || !isTimeHHMM(to) || from == to) continue;
			let days = parseDays(sec.values.days);
			if (!length(days)) continue;
			push(bedtimes, { pid, id: sec.name || '', from, to, days });
			usesLocalHours = true;
		}
	}
	sort(pauses, (a, b) => a.pid < b.pid ? -1 : (a.pid > b.pid ? 1 : 0));
	sort(bedtimes, (a, b) => a.pid < b.pid ? -1 : (a.pid > b.pid ? 1 : 0));

	for (let p in pauses) {
		let mExpr = 'ether saddr { ' + join(', ', personMacs[p.pid]) + ' }';
		if (p.until > 0) {
			push(rules, `\t\t${mExpr} meta time < ${p.until} reject`);
		} else {
			push(rules, `\t\t${mExpr} reject`);
		}
	}
	for (let b in bedtimes) {
		let mExpr = 'ether saddr { ' + join(', ', personMacs[b.pid]) + ' }';
		if (b.from < b.to) {
			push(rules, `\t\t${mExpr} ${daySetExpr(b.days)}${hourRangeExpr(b.from, endExclusive(b.to))}reject`);
		} else {
			// Overnight window: split at midnight and shift morning days forward by one day.
			let nextSeen = {};
			for (let d in b.days) nextSeen[DAY_NEXT[d]] = true;
			let nextDays = filter(DAY_ORDER, (d) => nextSeen[d]);
			push(rules, `\t\t${mExpr} ${daySetExpr(b.days)}${hourRangeExpr(b.from, '23:59:59')}reject`);
			if (b.to != '00:00')
				push(rules, `\t\t${mExpr} ${daySetExpr(nextDays)}${hourRangeExpr('00:00', endExclusive(b.to))}reject`);
		}
	}
	return rules;
}

function buildRules(sections) {
	let rules = buildPeopleRules(sections);
	let limits = [];
	for (let sec in sections) {
		if (sec.type != 'bw_limit') continue;
		let v = sec.values;
		if (v.enabled == '0') continue;
		let mac = lc(trim(v.mac || ''));
		if (!isMac(mac)) continue;
		push(limits, {
			mac,
			id: sec.name || '',
			ip: trim(v.ip || ''),
			down: parseMbps(v.down_mbps),
			up: parseMbps(v.up_mbps)
		});
	}
	sort(limits, (a, b) => {
		if (a.mac != b.mac) return a.mac < b.mac ? -1 : 1;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});

	for (let r in limits) {
		if (r.down != null && isIpv4(r.ip)) {
			let l = mbpsToNftLimit(r.down);
			push(rules, `\t\tip daddr ${r.ip} limit rate over ${l.kbps} kbytes/second burst ${l.burst} kbytes drop`);
		}
		if (r.up != null) {
			let l = mbpsToNftLimit(r.up);
			push(rules, `\t\tether saddr ${r.mac} limit rate over ${l.kbps} kbytes/second burst ${l.burst} kbytes drop`);
		}
	}
	return rules;
}

let raw = '';
try { raw = readfile(cfgPath) || ''; } catch (e) { raw = ''; }
let rules = buildRules(parseUci(raw));

if (!length(rules)) {
	if (mode == 'print') {
		print('# Managed by Flux — no active rules.\n');
		exit(0);
	}
	// `destroy` (nft >= 1.0.8; 25.12 ships 1.1.6) is a no-op when the table is absent.
	let d = system(['nft', 'destroy', 'table', 'inet', 'flux'], 5000);
	if (d != 0) fail(`nft destroy exited with ${d}`);
	unlink(ERR_PATH);
	unlink(TZ_STATE);
	exit(0);
}

// One nft batch: drop and rebuild the table atomically. A failing batch leaves the old rules in
// place, and a changed hook/priority cannot clash with the old chain (verified on nft 1.1.6).
let nftText = join('\n', [
	'destroy table inet flux',
	'table inet flux {',
	'\tchain forward {',
	'\t\ttype filter hook forward priority filter - 1; policy accept;',
	...rules,
	'\t}',
	'}',
	''
]);

if (mode == 'print') {
	print(nftText);
	exit(0);
}

let p = popen('nft -f - 2>&1', 'w');
if (!p) fail('failed to start nft');
p.write(nftText);
let rc = p.close();
if (rc != 0) fail(`nft rejected the rules (exit ${rc}); the previous rules stay active`);
unlink(ERR_PATH);
if (usesLocalHours) writefile(TZ_STATE, `${utcOffset()}\n`);
else unlink(TZ_STATE);
exit(0);
