#!/usr/bin/ucode
// Flux internet status light (LED Config > Internet status light), run by /etc/init.d/flux-netled.
//   net-led.uc run      the service: looks at the connection and sets the light
//   net-led.uc restore  gives the lights back as they were (service stopped, turned off or removed)
//   net-led.uc test     shows the three states once, 3 seconds each (starts in the background)
//   net-led.uc lights   the lights made from the LED names on stdin (tests/fixtures/net-led-lights.json)
//
// On by default. /etc/config/flux, section netled, all optional:
//   enabled 0 = off · style colour (blinks slowly) | steady (the same colours, always on) · dark 1 = keep the light off
//   ("Turn all LEDs off"). Up to 0.4.2 there was also style blink: one colour on every light. It counts as colour now.
//   main = the LED of a light with one colour, or one LED that can show every colour
//   list leds = every LED of that light; the ones a state does not use are kept off
// Without main it picks the light that suits best, but never one that has an LED rule: only the owner may decide that.
//
// An Adopted AP takes on/off, style and colours from its Gateway (public call flux.mesh identity, field light) and
// uses its own light. The last answer is kept in /etc/flux/netled-gateway for when the Gateway cannot be asked.
//
//             colour (unless chosen)                          a light with one colour
//   online    green                                           steady
//   nonet     yellow with a yellow LED, else blue, else       slow blink   connected, but no internet
//             red+green
//   down      red                                             fast blink   no connection to the router in front
// Every colour blinks slowly, or stays on with style steady. colour_online, colour_nonet and colour_down choose another
// one (COLOUR below); one that this light cannot make counts as not chosen.
//
// It changes no settings. An LED is written only when it does not already show what it should, so the light is
// also right again after OpenWrt's own LED service has run.
'use strict';

import { readfile, writefile, rename, unlink, open, access, lsdir, popen, stdin, mkdir } from 'fs';
import { cursor } from 'uci';

const LEDS = getenv('FLUX_LED_DIR') || '/sys/class/leds';
const PROC = getenv('FLUX_LED_PROC') || '/proc/net';
const RUN = getenv('FLUX_LED_RUN') || '/var/run';
const TMP = getenv('FLUX_LED_TMP') || '/tmp';
const UCI_DIR = getenv('FLUX_LED_UCI') || '/etc/config';
const PING = getenv('FLUX_LED_PING') || 'ping';
const STEP = +(getenv('FLUX_LED_STEP') || 1000); // ms in a second (tests run faster)

const FETCH = getenv('FLUX_LED_FETCH') || 'uclient-fetch';
const PAIR = '/usr/libexec/flux/mesh-pair.uc'; // flux-mesh; missing without it

const STATE = TMP + '/flux-netled.json';
const ORIG = RUN + '/flux-netled.orig';   // the lights before Flux touched them
const LOCK = RUN + '/flux-netled.lock';
const TEST = RUN + '/flux-netled.test';   // a test is showing: the service waits

const HEARD = (getenv('FLUX_LED_KEEP') || '/etc/flux') + '/netled-gateway'; // off | colour | steady | steady:green,blue,red

const EVERY = 10, AGAIN = 3;              // seconds between checks: all well / something is wrong
const IDLE = 60;                          // nothing to show it on
const ASK = +(getenv('FLUX_LED_ASK') || 30);                           // an Adopted AP asks its Gateway this often
const FAILS = 2;                          // failed checks in a row before the light changes
const TARGETS = ['1.1.1.1', '9.9.9.9'], TARGET6 = '2606:4700:4700::1111';
const SLOW = 700, FAST = 150;             // ms on and off
const TEST_S = 4;                         // almost three slow blinks

const isLed = (s) => type(s) == 'string' && match(s, /^[A-Za-z0-9:._-]{1,64}$/) && index(s, '..') < 0 && s != '.';
const isHost = (s) => type(s) == 'string' && match(s, /^[A-Za-z0-9:.][A-Za-z0-9:.-]{0,252}$/) != null;
const get = (led, file) => trim(readfile(`${LEDS}/${led}/${file}`) || '');
const put = (led, file, value) => writefile(`${LEDS}/${led}/${file}`, '' + value) != null;

function save(path, text) {
	if (writefile(path + '.tmp', text) != null) rename(path + '.tmp', path);
}

// ---- Which light (keep equal to statusLights and autoLight in src/lib/netLed.ts) ------------------

const COLOURS = ['red', 'green', 'blue', 'amber', 'yellow', 'orange', 'white', 'cyan', 'purple', 'violet', 'pink', 'lime'];
const AMBER = ['amber', 'yellow', 'orange'], MULTI = ['rgb', 'multicolor'];
const MAIN_ORDER = ['green', 'white', 'blue', 'cyan', 'lime'];
// A colour: the LEDs that make it together, unless the light has an LED of that very colour (OWN).
const COLOUR = {
	green: ['green'], yellow: ['red', 'green'], red: ['red'], blue: ['blue'],
	purple: ['red', 'blue'], cyan: ['green', 'blue'], white: ['red', 'green', 'blue']
};
const OWN = { yellow: AMBER, purple: ['purple', 'violet'] };
const STATES = ['online', 'nonet', 'down'];
const PREFERRED = ['internet', 'status', 'system', 'power', 'indicator'];

function suits(l) {
	for (let i = 0; i < length(PREFERRED); i++) if (index(lc(l.id), PREFERRED[i]) >= 0) return i;
	return 50;
}
// The LEDs of this light that make a colour, or null.
function ledsFor(leds, colour) {
	let named = (list) => {
		for (let c in list) for (let n in leds) if (index(split(n, ':'), c) >= 0) return n;
		return null;
	};
	let own = named(OWN[colour] || [colour]);
	if (own) return [own];
	let parts = map(COLOUR[colour] || [], (c) => named([c]));
	return length(parts) > 1 && index(parts, null) < 0 ? parts : null;
}
// The colour of each state: the chosen one, or what suits this light (keep equal to stateColours in netLed.ts).
function stateColours(can, realYellow, chosen) {
	let auto = { online: 'green', nonet: realYellow || index(can, 'blue') < 0 ? 'yellow' : 'blue', down: 'red' }, out = {};
	for (let s in STATES) out[s] = index(can, chosen?.[s]) >= 0 ? chosen[s] : auto[s];
	return out;
}
// leds: [{ name, timer }] -> [{ id, leds, colour, main, can }], the best one first
function lightsOf(leds) {
	let groups = {}, out = [];
	for (let led in sort([...leds], (a, b) => a.name < b.name ? -1 : 1)) {
		if (!isLed(led.name) || match(led.name, /^(input[0-9]+|mmc[0-9]+|nvme[0-9]+)|phy[0-9]/)) continue;
		let rest = [], colour = '';
		for (let p in split(led.name, ':')) {
			if (p == '') continue;
			if (colour == '' && (index(COLOURS, p) >= 0 || index(MULTI, p) >= 0)) colour = p;
			else push(rest, p);
		}
		let id = join(':', rest) || led.name;
		groups[id] ??= {};
		groups[id][colour] = led;
	}
	for (let id, g in groups) {
		let name = (list) => { for (let c in list) if (g[c]) return g[c].name; return null; };
		let multi = name(MULTI), first = values(g)[0], l = { id, leds: map(values(g), (x) => x.name) };
		l.colour = !!(multi || (g.red && g.green));
		l.can = l.colour ? filter(keys(COLOUR), (c) => multi || ledsFor(l.leds, c)) : [];
		l.main = multi || name(MAIN_ORDER) || first.name;
		if (l.colour || length(filter(values(g), (x) => x.name == l.main && x.timer))) push(out, l);
	}
	let rank = (l) => (l.colour ? 0 : 100) + suits(l);
	return sort(out, (a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));
}
// The light used when nobody chose one: named for it or able to show colours, and free of LED rules.
function autoLight(lights, ruled) {
	for (let l in lights)
		if ((l.colour || suits(l) < 50) && !length(filter(l.leds, (n) => index(ruled, n) >= 0))) return l;
	return null;
}

function config() {
	let c = cursor(UCI_DIR);
	c.load('flux');
	c.load('system');
	let s = c.get_all('flux', 'netled') || {}, off = false, ruled = [];
	c.foreach('system', 'system', (x) => { off = x.leds_off == '1'; });
	c.foreach('system', 'led', (x) => { push(ruled, x.sysfs); });
	if (!s.main) {
		let found = map(lsdir(LEDS) || [], (n) => ({ name: n, timer: match(get(n, 'trigger'), /(^|[ \[])timer/) != null }));
		s = { ...s, ...(autoLight(lightsOf(found), ruled) || {}) };
	}
	let led = (name) => isLed(s[name]) && access(`${LEDS}/${s[name]}/brightness`) ? s[name] : null;
	let all = filter(type(s.leds) == 'array' ? s.leds : [], isLed);
	if (led('main') && index(all, s.main) < 0) push(all, s.main);
	all = filter(all, (n) => access(`${LEDS}/${n}/brightness`));
	let inside = led('main') ? split(get(s.main, 'multi_index'), /[ \n]+/) : [];
	let multi = index(inside, 'red') >= 0 && index(inside, 'green') >= 0, can = [];
	if (multi) can = filter(keys(COLOUR), (c) => !length(filter(COLOUR[c], (p) => index(inside, p) < 0)));
	else if (ledsFor(all, 'red') && ledsFor(all, 'green')) can = filter(keys(COLOUR), (c) => ledsFor(all, c));
	let chosen = {};
	for (let x in STATES) chosen[x] = s['colour_' + x];
	let target = c.get('flux', 'monitor', 'probe_target'), m = c.get_all('flux', 'mesh') || {};
	return {
		on: s.enabled != '0', style: s.style == 'steady' ? 'steady' : 'colour', dark: s.dark == '1' || off,
		main: led('main'), leds: all, multi, can, chosen,
		targets: isHost(target) && index(TARGETS, target) < 0 ? [target, ...TARGETS] : TARGETS,
		gateway: m.role == 'agent' && m.mode != 'monitor' && match(m.gateway_ip || '', /^[0-9.]{7,15}$/) ? m.gateway_ip : null,
		mesh: m.mesh_id || 'flux'
	};
}

// ---- The Gateway of an Adopted AP ----------------------------------------------------------------

const now = () => clock(true)[0];
const CALL = '{"jsonrpc":"2.0","id":1,"method":"call","params":["00000000000000000000000000000000","flux.mesh","identity",%s]}';
let asked = null; // when
// What it asks for. A Gateway with an older Flux refuses a question it does not know: then the next one, and the first
// again after RETRY seconds, because it may have been updated.
const QUESTIONS = [{ colours: true, steady: true }, { colours: true }, {}], RETRY = 600;
let question = 0, refused = 0;

// Pairing (flux-mesh, mesh-pair.uc): with a key only an answer signed by this router's own Gateway counts.
function pairing(what) {
	let p = popen(`ucode ${PAIR} ${what} 2>/dev/null`, 'r'), out = trim(p?.read('all') || '');
	p?.close();
	return match(out, /^[0-9a-f]+$/) ? out : '';
}
function signed(nonce, reply) {
	let p = popen(`ucode ${PAIR} verify 2>/dev/null`, 'w');
	p?.write(sprintf('%J', { nonce, reply }));
	return p?.close() === 0;
}

function askGateway(c) {
	let kid = access(PAIR) ? pairing('kid') : '', nonce = kid ? pairing('nonce') : '';
	for (let scheme in ['https', 'http']) {
		let q = { ...(kid ? { nonce, kid } : {}), ...QUESTIONS[question] };
		let call = sprintf(CALL, sprintf('%J', q));
		// The address has only digits and dots (config()).
		let p = popen(`${FETCH} -q -T 3 --no-check-certificate --header='Content-Type: application/json' --post-data='${call}' -O - ${scheme}://${c.gateway}/ubus 2>/dev/null`);
		let r = null;
		try { r = json(p.read('all')); } catch (e) {}
		p?.close();
		if (question < length(QUESTIONS) - 1 && r?.result?.[0] == 2) { // invalid argument
			question++;
			refused = now();
			return askGateway(c);
		}
		let d = r?.result?.[1];
		if (type(d) != 'object') continue;
		if (kid && !signed(nonce, d)) return null;
		return d.role == 'controller' && d.mesh_id == c.mesh && match('' + d.light, /^(off|blink|(colour|steady)(:[a-z]+,[a-z]+,[a-z]+)?)$/) ? d.light : null;
	}
	return null;
}
// Puts the Gateway's choice over this router's own.
function follow(c) {
	if (!c.gateway) return c;
	let last = trim(readfile(HEARD) || '');
	if (asked == null || now() - asked >= ASK) {
		asked = now();
		if (question && asked - refused >= RETRY) question = 0;
		let light = askGateway(c);
		if (light && light != last) {
			mkdir(getenv('FLUX_LED_KEEP') || '/etc/flux');
			writefile(HEARD, light + '\n');
			last = light;
		}
	}
	c.on = last != 'off';
	c.style = match(last, /^steady/) ? 'steady' : 'colour';
	let said = split(split(last, ':')[1] || '', ',');
	for (let i = 0; i < length(STATES); i++) c.chosen[STATES[i]] = said[i];
	return c;
}

// ---- The lights ----------------------------------------------------------------------------------

const triggers = {}; // what the LED can do, read once
function active(led) {
	let t = get(led, 'trigger'), m = match(t, /\[([^\]]*)\]/);
	triggers[led] ??= split(replace(replace(t, '[', ''), ']', ''), /[ \n]+/); // the active one is in [ ]
	return m ? m[1] : t;
}

function steady(led, value) {
	if (active(led) == 'none' && get(led, 'brightness') == '' + value) return;
	put(led, 'trigger', 'none');
	put(led, 'brightness', value);
}
const full = (led) => get(led, 'max_brightness') || '255';

function blink(led, ms) {
	let now = active(led);
	if (index(triggers[led], 'timer') < 0) return steady(led, 0); // cannot blink: dark = not online
	if (now == 'timer' && get(led, 'delay_on') == '' + ms && get(led, 'delay_off') == '' + ms) return;
	put(led, 'trigger', 'none');
	put(led, 'brightness', full(led));
	put(led, 'trigger', 'timer');
	put(led, 'delay_on', ms);
	put(led, 'delay_off', ms);
}

const canBlink = (led) => (active(led), index(triggers[led], 'timer') >= 0);
const isLit = (led) => get(led, 'brightness') != '0';
// LEDs that make one colour together must go on and off together. Each has its own timer in the kernel, so they can
// also take turns. A few looks, or two that change at this very moment would count as that.
function inStep(leds) {
	for (let i = 0; i < 3; i++) {
		if (i) sleep(20);
		let on = length(filter(leds, isLit));
		if (on == 0 || on == length(leds)) return true;
	}
	return false;
}
// Writing a delay starts that LED's timer again, and the timer begins by switching the LED over. So: start them all at
// once, and when one is the wrong way round, switch only that one and start them all again.
function together(leds) {
	for (let i = 0; i < 5; i++) {
		for (let n in leds) put(n, 'delay_off', SLOW);
		sleep(20);
		if (inStep(leds)) return true;
		let first = isLit(leds[0]);
		for (let n in leds) if (isLit(n) != first) put(n, 'delay_off', SLOW);
		sleep(20);
	}
	return false;
}
function glow(leds) {
	for (let n in leds) steady(n, full(n));
}
// A colour: blinks slowly. An LED that cannot blink stays on: its colour says enough.
function pulse(leds) {
	if (length(filter(leds, canBlink)) < length(leds)) {
		glow(leds);
		return;
	}
	let going = (n) => active(n) == 'timer' && get(n, 'delay_on') == '' + SLOW && get(n, 'delay_off') == '' + SLOW;
	let pair = length(leds) > 1;
	if (length(filter(leds, going)) == length(leds) && (!pair || inStep(leds) || together(leds))) return;
	for (let n in leds) {
		put(n, 'trigger', 'none');
		put(n, 'brightness', full(n));
		put(n, 'trigger', 'timer');
		put(n, 'delay_on', SLOW);
		put(n, 'delay_off', SLOW);
	}
	if (pair) together(leds);
}

// One LED with several colours inside (multi_index "red green blue").
function mix(led, want) {
	let top = full(led), out = [];
	for (let c in split(get(led, 'multi_index'), /[ \n]+/)) push(out, index(want, c) >= 0 ? top : '0');
	let line = join(' ', out);
	if (get(led, 'multi_intensity') != line) put(led, 'multi_intensity', line);
}
const coloursOf = (c) => length(c.can) ? stateColours(c.can, !c.multi && ledsFor(c.leds, 'yellow')?.[0] != ledsFor(c.leds, 'red')?.[0], c.chosen) : null;

// Shows a state. Returns how: 'colour', 'steady', 'blink' (a light with one colour), 'dark', or '' when this router has
// none of the LEDs.
function show(c, state) {
	if (!length(c.leds)) return '';
	let lit = [], how = 'dark', colour = coloursOf(c)?.[state];
	if (!c.dark && colour) {
		lit = c.multi ? [c.main] : ledsFor(c.leds, colour);
		if (c.multi) mix(c.main, COLOUR[colour]);
		// First the ones it does not use: two colours never mix, not even for a moment.
		for (let n in c.leds) if (index(lit, n) < 0) steady(n, 0);
		if (c.style == 'steady') glow(lit);
		else pulse(lit);
		how = c.style;
	} else if (!c.dark) {
		let n = c.main || c.leds[0];
		if (state == 'online') steady(n, full(n));
		else blink(n, state == 'down' ? FAST : SLOW);
		lit = [n];
		how = 'blink';
	}
	for (let n in c.leds) if (index(lit, n) < 0) steady(n, 0);
	return how;
}

function remember(leds) {
	let orig = {};
	try { orig = json(readfile(ORIG)); } catch (e) {}
	let more = false;
	for (let n in leds) {
		if (orig[n]) continue;
		let t = active(n);
		orig[n] = { trigger: t, brightness: get(n, 'brightness') };
		if (t == 'timer') for (let d in ['delay_on', 'delay_off']) orig[n][d] = get(n, d);
		let mi = get(n, 'multi_intensity');
		if (mi) orig[n].multi_intensity = mi;
		more = true;
	}
	if (more) save(ORIG, sprintf('%J\n', orig));
}

// ---- The connection ------------------------------------------------------------------------------

const ping = (host, wait) => system([PING, '-q', '-c', '1', '-W', '' + wait, host], 1000 * (wait + 8)) == 0;

// Default routes: { v4: [{dev, gw}], v6: bool }. gw '' = a direct line (PPPoE, mobile, VPN).
function routes() {
	let out = { v4: [], v6: false };
	for (let l in split(readfile(PROC + '/route') || '', '\n')) {
		let f = split(trim(l), /[ \t]+/);
		if (length(f) < 8 || f[1] != '00000000' || f[7] != '00000000' || !(hex(f[3]) & 1) || (hex(f[3]) & 0x200)) continue;
		let ip = [];
		for (let i = 6; i >= 0; i -= 2) push(ip, hex(substr(f[2], i, 2)));
		push(out.v4, { dev: f[0], gw: f[2] == '00000000' ? '' : join('.', ip) });
	}
	for (let l in split(readfile(PROC + '/ipv6_route') || '', '\n')) {
		let f = split(trim(l), /[ \t]+/);
		// 0x200 = "reject" route
		if (length(f) >= 10 && match(f[0], /^0+$/) && f[1] == '00' && f[9] != 'lo' && !(hex(f[8]) & 0x200)) out.v6 = true;
	}
	return out;
}

// Does the next router answer on the cable or Wi-Fi? Many ignore ping, but none can ignore the address question.
function reachable(r) {
	if (!r.gw || ping(r.gw, 1)) return true;
	for (let l in split(readfile(PROC + '/arp') || '', '\n')) {
		let f = split(trim(l), /[ \t]+/);
		if (f[0] == r.gw && f[5] == r.dev) return (hex(f[2]) & 2) != 0;
	}
	return !length(filter(split(readfile(PROC + '/arp') || '', '\n'), (l) => index(l, 'HW address') >= 0));
}

function look(c) {
	let r = routes();
	if (!length(r.v4) && !r.v6) return 'down';
	if (length(r.v4)) for (let t in c.targets) if (ping(t, 2)) return 'online';
	if (r.v6 && ping(TARGET6, 2)) return 'online';
	if (r.v6) return 'nonet';
	for (let x in r.v4) if (reachable(x)) return 'nonet';
	return 'down';
}

// ---- Commands ------------------------------------------------------------------------------------

const testing = () => { let t = +(readfile(TEST) || 0); return t && now() < t; };

// Gives lights back as they were, all but `keep`.
function giveBack(keep) {
	let orig = null;
	try { orig = json(readfile(ORIG)); } catch (e) {}
	let left = {}, back = {};
	for (let n, o in orig) {
		if (index(keep, n) >= 0) { left[n] = o; continue; }
		if (!isLed(n) || !access(`${LEDS}/${n}/brightness`)) continue;
		put(n, 'trigger', 'none');
		if (o.multi_intensity) put(n, 'multi_intensity', o.multi_intensity);
		put(n, 'brightness', o.brightness);
		if (o.trigger && o.trigger != 'none') put(n, 'trigger', o.trigger);
		for (let d in ['delay_on', 'delay_off']) if (o[d]) put(n, d, o[d]);
		back[n] = true;
	}
	if (length(left)) save(ORIG, sprintf('%J\n', left));
	else unlink(ORIG);
	// An LED with its own rule (LuCI: LED Configuration) also needs that rule's details back.
	let ruled = false, c = cursor(UCI_DIR);
	c.load('system');
	c.foreach('system', 'led', (s) => { if (back[s.sysfs]) ruled = true; });
	if (ruled) system(['/etc/init.d/led', 'restart'], 20000);
}

function run() {
	let lock = open(LOCK, 'w');
	if (!lock || !lock.lock('xn')) exit(1); // the one before has not ended yet; procd starts it again
	let state = 'checking', since = time(), fails = 0, used = '';
	for (;;) {
		let c = follow(config()), wait = EVERY, how = 'off';
		let use = c.on ? c.leds : [];
		if (join(' ', use) != used) {
			giveBack(use);
			used = join(' ', use);
		}
		if (!c.on || !length(use)) {
			state = 'checking';
			fails = 0;
			how = c.on ? '' : 'off';
			wait = c.gateway ? ASK : IDLE;
		} else {
			remember(use);
			let seen = look(c), wrong = seen != 'online';
			fails = wrong ? fails + 1 : 0;
			if (seen != state && (!wrong || fails >= FAILS)) {
				state = seen;
				since = time();
			}
			if (wrong) wait = AGAIN;
			// Until the first result the light stays as OpenWrt set it at start-up.
			if (!testing()) how = state == 'checking' && !c.dark ? c.style : show(c, state);
			else how = c.style;
		}
		save(STATE, sprintf('%J\n', { state, since, checked: time(), shows: how, style: c.style, main: c.main, gateway: c.gateway,
			colours: coloursOf(c), can: c.can }));
		sleep(wait * STEP);
	}
}

function restore() {
	// Wait until the service has really ended, or it would light the LED again.
	let lock = open(LOCK, 'w');
	for (let i = 0; lock && !lock.lock('xn') && i < 60; i++) sleep(STEP / 5);
	unlink(STATE);
	unlink(TEST);
	giveBack([]);
}

function test() {
	let c = config(), last = null;
	try { last = json(readfile(STATE)); } catch (e) {}
	if (!last || c.dark || !length(c.leds) || last.shows == 'off') exit(1); // only while the light is in use
	c.style = last.style;
	if (last.colours) c.chosen = last.colours; // an Adopted AP: those of its Gateway
	writefile(TEST, '' + (now() + 3 * TEST_S + 2));
	for (let s in ['online', 'nonet', 'down']) {
		show(c, s);
		sleep(TEST_S * STEP);
	}
	unlink(TEST);
	last = null;
	try { last = json(readfile(STATE)); } catch (e) {}
	if (last && last.state != 'checking') show(c, last.state);
}

switch (ARGV[0]) {
case 'run': run(); break;
case 'restore': restore(); break;
case 'test':
	exit(access(STATE) ? system(`${sourcepath()} test-now </dev/null >/dev/null 2>&1 &`) : 1);
case 'test-now': test(); break;
case 'lights': {
	let q = json(stdin.read('all')), l = lightsOf(q.leds);
	print(sprintf('%J\n', { lights: l, auto: autoLight(l, q.ruled)?.main }));
	break;
}
default:
	warn('usage: net-led.uc run|restore|test|lights\n');
	exit(2);
}
