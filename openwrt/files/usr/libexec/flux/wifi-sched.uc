#!/usr/bin/ucode
// Flux Wi-Fi schedule runner (U-TD5B, TO_DO item 5, option B).
// Invoked by cron (`# flux-wifisched`) with NO arguments from the UI.
// Reads committed /etc/config/flux (`config wifisched`), skips non-AP interfaces (sta/mesh backhaul,
// WDS / multi-AP backhaul BSSes), and tracks interfaces it downed in /tmp/flux-wifisched.state
// (RAM-only, no flash wear). Every run re-asserts the wanted state, so a `wifi` reload (Wireless save,
// mesh sync, LuCI) that brings a scheduled-off SSID back up is undone within a minute.
// When no enabled schedule is left and nothing is down any more, it removes its own cron line, so
// deleting a schedule in the middle of a quiet window still brings the Wi-Fi back first.
import { readfile, writefile, rename, unlink, chmod, popen } from 'fs';

const CFG_PATH = getenv('FLUX_UCI_FILE') || '/etc/config/flux';
const STATE_PATH = getenv('FLUX_WIFISCHED_STATE') || '/tmp/flux-wifisched.state';
const CRON_PATH = getenv('FLUX_CRONTAB') || '/etc/crontabs/root';
const CRON_MARK = '# flux-wifisched';
const SYSNET = getenv('FLUX_SYSNET') || '/sys/class/net';
const DRY_RUN = ARGV[0] == '--dry-run';
// OpenWrt writes this file (RAM) when the time service first says that the clock is right.
const TIME_VALID = getenv('FLUX_TIME_VALID') || '/var/state/dnsmasqsec';
const CLOCK_WAIT_SEC = 900;

// In OpenWrt ucode, localtime().wday is 1..7 (Mon=1 .. Sun=7).
const WDAY_KEY = ['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const PREV_DAY = { mon: 'sun', tue: 'mon', wed: 'tue', thu: 'wed', fri: 'thu', sat: 'fri', sun: 'sat' };

function parseWords(line) {
	let out = [], cur = '', inWord = false, len = length(line);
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
			let j = i + 1, closed = false;
			for (; j < len; j++) {
				let ch = substr(line, j, 1);
				if (ch == '"') { closed = true; break; }
				if (ch == '\\' && j + 1 < len) { j++; ch = substr(line, j, 1); }
				cur += ch;
			}
			if (!closed) return null;
			i = j;
		} else if (c == '\\' && i + 1 < len) {
			i++; cur += substr(line, i, 1);
		} else {
			cur += c;
		}
	}
	if (inWord) push(out, cur);
	return out;
}

function parseUci(text) {
	let out = [], cur = null;
	for (let raw in split(text || '', '\n')) {
		let w = parseWords(trim(raw));
		if (!w || !length(w)) continue;
		if (w[0] == 'package') continue;
		if (w[0] == 'config' && w[1]) {
			cur = { type: w[1], name: w[2] || '', values: {} };
			push(out, cur);
		} else if (w[0] == 'option' && w[1] && cur) {
			cur.values[w[1]] = w[2] == null ? '' : w[2];
		} else if (w[0] == 'list' && w[1] && cur) {
			if (type(cur.values[w[1]]) != 'array') cur.values[w[1]] = [];
			push(cur.values[w[1]], w[2] == null ? '' : w[2]);
		}
	}
	return out;
}

function isTimeHHMM(s) {
	return type(s) == 'string' && match(s, /^([01][0-9]|2[0-3]):[0-5][0-9]$/) != null;
}

function toMins(hhmm) {
	let p = split(hhmm, ':');
	return int(p[0]) * 60 + int(p[1]);
}

function parseDays(raw) {
	// POSIX ERE in ucode treats \s inside [...] as literal 's'; use explicit whitespace.
	let arr = type(raw) == 'array' ? raw : split(trim('' + (raw || '')), /[ \t\r\n,]+/);
	let set = {};
	for (let d in arr) {
		let k = lc(trim('' + d));
		if (PREV_DAY[k]) set[k] = true;
	}
	return set;
}

function inQuietWindow(sched, dayKey, curMins) {
	let fromM = toMins(sched.off_from);
	let toM = toMins(sched.off_to);
	if (fromM == toM) return false;
	if (fromM < toM) {
		return !!sched.days[dayKey] && curMins >= fromM && curMins < toM;
	}
	// Overnight window: evening on scheduled days, morning after midnight on next day.
	if (sched.days[dayKey] && curMins >= fromM) return true;
	if (sched.days[PREV_DAY[dayKey]] && curMins < toM) return true;
	return false;
}

function isSafeIfname(s) {
	return type(s) == 'string' && match(s, /^[a-zA-Z0-9._-]{1,32}$/) != null;
}

function getWirelessStatus() {
	// Test hook (scripts/test, tests): read a saved `network.wireless status` reply instead of ubus.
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

// IFF_UP (0x1) from /sys/class/net/<if>/flags; null when the interface does not exist.
function isUp(ifname) {
	let f = readfile(SYSNET + '/' + ifname + '/flags');
	if (f == null) return null;
	return (hex(trim(f)) & 1) == 1;
}

// HW-100: most routers have no clock battery. After a power cut they run on an old time until the internet sets it,
// so nothing is turned off then. Without internet the time never gets confirmed: after 15 minutes it counts anyway.
function clockKnown() {
	if (readfile(TIME_VALID) != null) return true;
	let up = +(getenv('FLUX_UPTIME') ?? split(readfile('/proc/uptime') || '0', ' ')[0]);
	return up >= CLOCK_WAIT_SEC;
}

function readState() {
	try {
		let d = json(readfile(STATE_PATH) || '{}');
		return type(d) == 'object' ? d : {};
	} catch (e) {
		return {};
	}
}

let rawCfg = '';
try { rawCfg = readfile(CFG_PATH) || ''; } catch (e) { rawCfg = ''; }
let secs = parseUci(rawCfg);

let now = localtime();
let dayKey = WDAY_KEY[now.wday] || '';
let curMins = now.hour * 60 + now.min;

let known = clockKnown();
let quietSsids = {};
let enabledCount = 0;
if (dayKey) {
	for (let s in secs) {
		if (s.type != 'wifisched') continue;
		if (s.values.enabled == '0') continue;
		let ssid = trim('' + (s.values.ssid || ''));
		let from = trim('' + (s.values.off_from || ''));
		let to = trim('' + (s.values.off_to || ''));
		let days = parseDays(s.values.days);
		if (!ssid || !isTimeHHMM(from) || !isTimeHHMM(to) || !length(keys(days))) continue;
		enabledCount++;
		if (known && inQuietWindow({ off_from: from, off_to: to, days }, dayKey, curMins)) {
			quietSsids[ssid] = true;
		}
	}
}

let wst = getWirelessStatus();
let prevDown = readState();
let nextDown = {};
let actions = [];
let seen = {};
let radioOf = {}; // ifname → radio

for (let radioName, rdata in wst) {
	if (type(rdata) != 'object' || type(rdata.interfaces) != 'array') continue;
	for (let iface in rdata.interfaces) {
		if (type(iface) != 'object' || type(iface.config) != 'object') continue;
		// Never touch client (sta), mesh or WDS / multi-AP backhaul interfaces.
		let c = iface.config;
		let mode = c.mode || 'ap';
		if (mode != 'ap') continue;
		if (c.wds == '1' || c.wds === true || c.multi_ap == '1' || c.multi_ap == '2' || c.multi_ap == '3') continue;
		if (c.disabled == '1' || c.disabled === true) continue;
		let ssid = trim('' + (c.ssid || ''));
		let ifname = iface.ifname || '';
		if (!ssid || !isSafeIfname(ifname)) continue;
		seen[ifname] = true;
		radioOf[ifname] = radioName;
		let up = isUp(ifname);
		if (quietSsids[ssid]) {
			// An interface that is not there (radio restarting) was not turned off; it is judged again in a minute.
			if (up !== null) nextDown[ifname] = true;
			// Re-assert every run: a wifi reload may have brought it back up.
			if (up === true) push(actions, { op: 'down', ifname, ssid });
		} else if (prevDown[ifname]) {
			// Only bring back interfaces that Flux itself took down.
			push(actions, { op: 'up', ifname, ssid });
		}
	}
}
// An interface Flux took down that the status no longer lists (radio reconfigured): bring it back.
for (let ifname in keys(prevDown)) {
	if (!seen[ifname] && isSafeIfname(ifname) && isUp(ifname) === false) push(actions, { op: 'up', ifname, ssid: '' });
}

let removeCron = enabledCount == 0 && !length(keys(nextDown));

if (DRY_RUN) {
	print(sprintf('%J\n', { dayKey, curMins, quietSsids: keys(quietSsids), actions, removeCron }));
	exit(0);
}

// HW-118: on mt76 (OpenWrt 25.12.7) an access point can stay silent after `ip link set down` and `up`: the
// interface is up but has no SSID, so no device sees the network in the morning. null = cannot tell.
function isSilent(ifname) {
	let p = popen(`iw dev '${ifname}' info 2>/dev/null`, 'r');
	if (!p) return null;
	let out = p.read('all') || '';
	if (p.close() != 0) return null;
	return match(out, /\n[ \t]*ssid /) == null;
}
function radioCall(method, radio) {
	system(['ubus', 'call', 'network.wireless', method, sprintf('%J', { device: radio })], 15000);
}

let wakened = [];
for (let a in actions) {
	let rc = system(['ip', 'link', 'set', a.ifname, a.op], 5000);
	// A failed down is not recorded as down; a failed up stays recorded so the next run retries.
	if (a.op == 'down' && rc != 0) delete nextDown[a.ifname];
	if (a.op == 'up' && rc != 0) nextDown[a.ifname] = true;
	if (a.op == 'up' && rc == 0 && radioOf[a.ifname]) push(wakened, a.ifname);
}
if (length(wakened)) {
	system(['sleep', '2'], 5000);
	let silent = {};
	for (let ifname in wakened) if (isSilent(ifname)) silent[radioOf[ifname]] = true;
	// `wifi reload` does nothing while the settings are the same: only a restart of that radio helps (as in ap-revive.uc).
	for (let radio in keys(silent)) {
		system(['logger', '-t', 'flux', `HW-118: ${radio} stayed silent after its quiet hours; restarting the radio`], 5000);
		radioCall('down', radio);
		radioCall('up', radio);
	}
	// The restart also starts networks of that radio that are still in quiet hours: off again as soon as they are up.
	let quiet = filter(keys(nextDown), (n) => silent[radioOf[n]]);
	for (let i = 0; i < 15 && length(quiet); i++) {
		system(['sleep', '1'], 5000);
		quiet = filter(quiet, (n) => isUp(n) !== true || system(['ip', 'link', 'set', n, 'down'], 5000) != 0);
	}
}
if (length(keys(nextDown))) removeCron = false;

if (length(keys(nextDown))) {
	if (writefile(STATE_PATH + '.tmp', sprintf('%J\n', nextDown)) != null) rename(STATE_PATH + '.tmp', STATE_PATH);
} else {
	unlink(STATE_PATH);
}

if (removeCron) {
	// Self-clean: keep every other crontab line; busybox crond re-reads users listed in cron.update.
	let cur = readfile(CRON_PATH);
	if (cur != null && index(cur, CRON_MARK) >= 0) {
		let kept = filter(split(cur, '\n'), (l) => index(l, CRON_MARK) < 0 && trim(l) != '');
		let next = length(kept) ? join('\n', kept) + '\n' : '';
		if (writefile(CRON_PATH + '.flux-tmp', next) != null && chmod(CRON_PATH + '.flux-tmp', 0o600) && rename(CRON_PATH + '.flux-tmp', CRON_PATH)) {
			let dir = match(CRON_PATH, /^(.*)\/([^\/]+)$/);
			if (dir) writefile(dir[1] + '/cron.update', dir[2] + '\n');
		}
	}
}
exit(0);
