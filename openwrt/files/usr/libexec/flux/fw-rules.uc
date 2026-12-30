#!/usr/bin/ucode
// Flux firewall include builder (U-TD7bw; extended by U-TD10 for People pause/bedtime).
// Reads COMMITTED /etc/config/flux directly so uncommitted staged edits never leak into the firewall,
// validates every value strictly, and atomically replaces `table inet flux` via `nft -f -`.
// It also cuts devices off at once (HW-75): fw4 accepts packets of open connections before it looks at
// any rule, so Flux's own Block, Pause and Schedule rules (/etc/config/firewall) would only stop new
// connections. This chain runs before fw4's and stops both directions, open connections included.
// Usage: fw-rules.uc [--print | --apply]
import { readfile, writefile, unlink, popen } from 'fs';

const mode = ARGV[0] == '--apply' ? 'apply' : 'print';
const cfgPath = getenv('FLUX_UCI_FILE') || '/etc/config/flux';
const fwCfgPath = getenv('FLUX_FW_UCI_FILE') || '/etc/config/firewall';
// Written by fw4 just before it runs this include: the devices of each zone. (`fw4 zone <name>` would
// wait forever for the lock that fw4 holds while it runs its includes.)
const FW4_STATE = getenv('FLUX_FW4_STATE') || '/var/run/fw4.state';
// Last --apply failure, read by the UI after a firewall reload (fw4 only logs include errors).
const ERR_PATH = '/tmp/flux-fw-rules.err';
// UTC offset the bedtime hours were compiled with (nft turns local times into UTC at load).
// /usr/libexec/flux/tz-watch rebuilds the rules when the router's offset no longer matches
// (DST change, timezone edit). Absent when no rule depends on the time of day.
const TZ_STATE = '/var/run/flux-fw-rules.tz';
let usesLocalHours = false;
// Present while fw4 itself has Flux schedule rules: their hours need a firewall reload after a DST change.
const FW4_HOURS = '/var/run/flux-fw-rules.fw4';
let fw4Hours = false;
// Present while flow offloading is on: the moments ("<weekday 1-7> HH:MM") a schedule starts. Offloaded
// connections skip every chain, so tz-watch reloads the firewall then, which ends the offloading.
const STARTS = '/var/run/flux-fw-rules.starts';
let starts = {};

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

// Sets and limits the rules refer to (written before the chain in the table).
let objects = [];

function noteStarts(days, from) {
	for (let i, d in DAY_ORDER)
		if (!length(days) || index(days, d) >= 0) starts[`${i + 1} ${substr(from, 0, 5)}`] = true;
}

let neighbours = null;
// Addresses a device uses right now, so its downloads stop before it sends another packet.
function knownAddresses(macs, v6) {
	if (neighbours == null) {
		neighbours = [];
		let p = popen('ip neigh show 2>/dev/null', 'r');
		for (let line in split(p?.read('all') || '', '\n')) {
			let m = match(line, /^([0-9a-fA-F.:]+) dev [^ ]+ lladdr ([0-9a-fA-F:]{17}) /);
			if (m) push(neighbours, { ip: lc(m[1]), mac: lc(m[2]) });
		}
		p?.close();
	}
	let seen = {};
	for (let n in neighbours) {
		if (index(macs, n.mac) < 0) continue;
		if (v6 ? (index(n.ip, ':') >= 0 && !match(n.ip, /^fe[89ab]/)) : isIpv4(n.ip)) seen[n.ip] = true;
	}
	return slice(keys(seen), 0, 64);
}

// Packets towards a device carry its IP address, not its MAC address: note the addresses it sends from.
// They are forgotten after 5 quiet minutes, so an address handed to another device is not held back.
function addAddressSets(rules, id, mExpr, macs) {
	for (let v6 in [false, true]) {
		let ips = knownAddresses(macs, v6), fam = v6 ? 'ip6' : 'ip', name = `cut${v6 ? 6 : 4}_${id}`;
		push(objects, `\tset ${name} {\n\t\ttype ${v6 ? 'ipv6_addr' : 'ipv4_addr'}\n\t\tsize 256\n\t\tflags dynamic,timeout\n\t\ttimeout 5m\n` +
			(length(ips) ? `\t\telements = { ${join(', ', ips)} }\n` : '') + '\t}');
		push(rules, `\t\t${mExpr} ${v6 ? 'ip6 saddr != fe80::/10 ' : ''}update @${name} { ${fam} saddr }`);
	}
}

// Both directions; `when` = time condition, `out`/`back` = devices of the zone (or '' for any network).
function addCut(rules, id, mExpr, when, out, back) {
	push(rules, `\t\t${mExpr} ${out}${when}meta l4proto tcp reject with tcp reset`);
	push(rules, `\t\t${mExpr} ${out}${when}reject`);
	push(rules, `\t\t${back}ip daddr @cut4_${id} ${when}drop`);
	push(rules, `\t\t${back}ip6 daddr @cut6_${id} ${when}drop`);
}

// Devices of a firewall zone, from fw4's own state.
function zoneDevices(name) {
	let st = null;
	try { st = json(readfile(FW4_STATE) || 'null'); } catch (e) {}
	let seen = {};
	for (let z in (type(st) == 'object' && type(st.zones) == 'array' ? st.zones : [])) {
		if (z?.name != name || type(z.match_devices) != 'array') continue;
		for (let d in z.match_devices)
			if (type(d) == 'string' && match(d, /^[A-Za-z0-9_.@-]{1,15}$/)) seen[d] = true;
	}
	return sort(keys(seen));
}

const CUT_KEYS = ['name', 'src', 'dest', 'src_mac', 'proto', 'target', 'enabled', 'start_time', 'stop_time', 'weekdays'];

// Flux's Block / Pause / Schedule rules in /etc/config/firewall, exactly as Flux writes them. A rule that
// somebody narrowed by hand (a port, an address, other hours) stays with fw4 alone.
function buildCutRules(sections) {
	let rules = [], known = {}, zones = {};
	for (let sec in sections) {
		let v = sec.values;
		if (sec.type != 'rule' || type(v.name) != 'string' || !match(v.name, /^(Block:|Parental)/)) continue;
		if (v.enabled == '0' || (v.target != 'REJECT' && v.target != 'DROP') || v.proto != 'all') continue;
		if (length(filter(keys(v), (k) => index(CUT_KEYS, k) < 0))) continue;
		let mac = lc(trim(type(v.src_mac) == 'array' ? (length(v.src_mac) == 1 ? v.src_mac[0] : '') : '' + (v.src_mac || '')));
		if (!isMac(mac) || type(v.dest) != 'string') continue;

		let when = '';
		let rawDays = type(v.weekdays) == 'array' ? v.weekdays : filter(split(trim('' + (v.weekdays || '')), /[ \t]+/), (d) => length(d) > 0);
		let days = parseDays(rawDays);
		if (length(days) != length(rawDays)) continue;
		if (v.start_time || v.stop_time || length(days)) {
			let from = '' + (v.start_time || '00:00:00'), to = '' + (v.stop_time || '23:59:59');
			let hhmmss = /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/;
			if (!match(from, hhmmss) || !match(to, hhmmss)) continue;
			if (length(from) == 5) from += ':00';
			if (length(to) == 5) to += ':00';
			// nft refuses a range that runs backwards, and would then refuse the whole table.
			if (from >= to) continue;
			when = daySetExpr(days) + hourRangeExpr(from, to);
			usesLocalHours = fw4Hours = true;
			noteStarts(days, from);
		}

		zones[v.dest] ??= zoneDevices(v.dest);
		if (!length(zones[v.dest])) continue;
		let devs = '{ ' + join(', ', map(zones[v.dest], (d) => `"${d}"`)) + ' } ';
		let id = replace(mac, /:/g, ''), mExpr = `ether saddr ${mac}`;
		if (!known[id]) {
			known[id] = true;
			addAddressSets(rules, id, mExpr, [mac]);
		}
		addCut(rules, id, mExpr, when, 'oifname ' + devs, 'iifname ' + devs);
	}
	return rules;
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

	let macSet = (pid) => 'ether saddr { ' + join(', ', personMacs[pid]) + ' }';
	let known = {};
	for (let c in [...pauses, ...bedtimes]) {
		if (known[c.pid]) continue;
		known[c.pid] = true;
		addAddressSets(rules, `p_${c.pid}`, macSet(c.pid), personMacs[c.pid]);
	}
	for (let p in pauses)
		addCut(rules, `p_${p.pid}`, macSet(p.pid), p.until > 0 ? `meta time < ${p.until} ` : '', '', '');
	for (let b in bedtimes) {
		let id = `p_${b.pid}`, mExpr = macSet(b.pid);
		noteStarts(b.days, b.from);
		if (b.from < b.to) {
			addCut(rules, id, mExpr, daySetExpr(b.days) + hourRangeExpr(b.from, endExclusive(b.to)), '', '');
		} else {
			// Overnight window: split at midnight and shift morning days forward by one day.
			let nextSeen = {};
			for (let d in b.days) nextSeen[DAY_NEXT[d]] = true;
			let nextDays = filter(DAY_ORDER, (d) => nextSeen[d]);
			addCut(rules, id, mExpr, daySetExpr(b.days) + hourRangeExpr(b.from, '23:59:59'), '', '');
			if (b.to != '00:00')
				addCut(rules, id, mExpr, daySetExpr(nextDays) + hourRangeExpr('00:00', endExclusive(b.to)), '', '');
		}
	}
	return rules;
}

// Download limit. The packets to a device carry its IP address, not its MAC address, and a device keeps
// changing its IPv6 addresses. So the firewall notes the source address of every IPv6 packet the device
// (its MAC address) sends to the internet: the answers go to exactly these. One limit for both families.
function addDownloadLimit(rules, r, id) {
	let l = mbpsToNftLimit(r.down);
	push(objects, `\tlimit dl_${id} {\n\t\trate over ${l.kbps} kbytes/second burst ${l.burst} kbytes\n\t}`);
	push(objects, `\tset ip6_${id} {\n\t\ttype ipv6_addr\n\t\tsize 256\n\t\tflags dynamic,timeout\n\t\ttimeout 1h\n\t}`);
	push(rules, `\t\tether saddr ${r.mac} ip6 saddr != fe80::/10 update @ip6_${id} { ip6 saddr }`);
	push(rules, `\t\tip6 daddr @ip6_${id} limit name "dl_${id}" drop`);
	if (isIpv4(r.ip)) push(rules, `\t\tip daddr ${r.ip} limit name "dl_${id}" drop`);
}

function buildRules(sections, fwSections) {
	let rules = [...buildPeopleRules(sections), ...buildCutRules(fwSections)];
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

	let used = {};
	for (let r in limits) {
		if (r.down != null) {
			let id = replace(r.mac, /:/g, '');
			used[id] = (used[id] || 0) + 1;
			addDownloadLimit(rules, r, used[id] > 1 ? `${id}_${used[id]}` : id);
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
let fwRaw = '';
try { fwRaw = readfile(fwCfgPath) || ''; } catch (e) { fwRaw = ''; }
let fwSections = parseUci(fwRaw);
let rules = buildRules(parseUci(raw), fwSections);
let offload = length(filter(fwSections, (s) => s.type == 'defaults' && s.values.flow_offloading == '1')) > 0;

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
	unlink(FW4_HOURS);
	unlink(STARTS);
	exit(0);
}

// One nft batch: drop and rebuild the table atomically. A failing batch leaves the old rules in
// place, and a changed hook/priority cannot clash with the old chain (verified on nft 1.1.6).
let nftText = join('\n', [
	'destroy table inet flux',
	'table inet flux {',
	...objects,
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
if (fw4Hours) writefile(FW4_HOURS, '');
else unlink(FW4_HOURS);
if (offload && length(starts)) writefile(STARTS, join('\n', sort(keys(starts))) + '\n');
else unlink(STARTS);
exit(0);
