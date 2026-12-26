// The decisions of the wireless backhaul, tick by tick, without radios. Run by backhaul-checks.sh on OpenWrt:
//   ucode -L <dir with backhaul-rules.uc> backhaul-rules-test.uc
import * as R from './backhaul-rules.uc';

let failed = 0;
function is(name, got, want) {
	let ok = sprintf('%J', got) == sprintf('%J', want);
	if (!ok) failed++;
	print(ok ? '  PASS  ' : '  FAIL  ', name, ok ? '' : sprintf(' (got %J, want %J)', got, want), '\n');
}
const ID = { gw: '02:00:00:00:00:01', a: '02:00:00:00:00:0a', b: '02:00:00:00:00:0b', c: '02:00:00:00:00:0c' };
const me = { id: ID.c, mesh: 'abcdef', cableSide: {}, busy: {} };
// A parent as heard: name, snr, then what it announces.
function heard(who, snr, a, band) {
	band ??= '5';
	return {
		bssid: (band == '5' ? '42' : '46') + substr(ID[who], 2), band, freq: band == '5' ? 5180 : 2412, snr, signal: snr - 92,
		width: band == '5' ? 80 : 20, a: { mesh: 'abcdef', hop: 0, band24: false, path: 0, busy: 0, id: ID[who], via: [], ...(a || {}) }
	};
}
const first = (cands, m) => R.rank(cands, m || me, '5')[0]?.a?.id;

print('--- announcement\n');
let ann = { mesh: 'abcdef', hop: 1, band24: true, path: 433, busy: 27, id: ID.a, via: [ID.gw] };
let hex = R.encode(ann);
is('one element with the right length', hexdec(substr(hex, 2, 2)) == chr(length(hex) / 2 - 2) && substr(hex, 0, 2), 'dd');
is('comes back unchanged', R.decode(hexdec(substr(hex, 4))), ann);
is('no way to the Gateway', R.decode(hexdec(substr(R.encode({ ...ann, hop: R.HOP_NONE, via: [] }), 4)))?.hop, 255);
is('cut short', R.decode(hexdec(substr(hex, 4, 40))), null);
is('another vendor', R.decode(hexdec('0050f2020101800003a4000027a4000042435e0062322f00')), null);
is('claims more routers than it lists', R.decode(hexdec(substr(hex, 4, 38) + 'ff')), null);
is('impossible hop count', R.decode(hexdec(substr(R.encode({ ...ann, hop: 9 }), 4))), null);
is('not a string', R.decode(null), null);

print('--- choosing\n');
is('the louder parent loses when its way is slower', first([heard('a', 50, { hop: 1, path: 90, via: [ID.gw] }), heard('gw', 27)]), ID.gw);
is('one hop more wins when the direct link is poor', first([heard('a', 45, { hop: 1, path: 780, via: [ID.gw] }), heard('gw', 12)]), ID.a);
is('a crowded parent loses', first([heard('a', 40, { busy: 80 }), heard('b', 36)]), ID.b);
is('same speed: fewer hops', first([heard('a', 60, { hop: 1, path: 60000, band24: true }), heard('b', 60)]), ID.b);
is('a slow cable counts', first([heard('a', 60, { path: 94 }), heard('b', 30)]), ID.b);
is('never a third wireless hop', R.refuse(heard('a', 50, { hop: 2, path: 300, via: [ID.b, ID.gw] }), me), 'too far');
is('never its own child', R.refuse(heard('a', 50, { hop: 1, path: 300, via: [ID.c, ID.gw] }), me), 'below this router');
is('never a parent on its own cable', R.refuse(heard('a', 50), { ...me, cableSide: { [ID.a]: true } }), 'on the same cable');
is('never a parent without a way out', R.refuse(heard('a', 50, { hop: 255 }), me), 'no way to the Gateway');
is('never another mesh', R.refuse(heard('a', 50, { mesh: '000000' }), me), 'mesh');
is('never a network without announcement', R.refuse({ ...heard('a', 50), a: null }, me), 'mesh');
is('not worth trying', R.refuse(heard('a', 9), me), 'too weak');
is('half of the air is taken by others', R.pathRate(800, { hop: 0, path: 0, busy: 50 }, '5', 20), 400.0);
is('one channel twice shares the air', int(R.pathRate(800, { hop: 1, band24: false, path: 800, busy: 0 }, '5', 0)), 400);
is('two bands do not', R.pathRate(800, { hop: 1, band24: true, path: 100, busy: 0 }, '5', 0), 100);

// Plays ticks of 5 s. `air` answers a look at a band; `link` says what the radio reports.
function play(opt) {
	let w = { now: 1000, st: null, up: null, log: [], gateway: true, cable: false, bands: ['5', '24'], air: {}, dead: {}, signal: -50, ...opt };
	w.st = R.start(w.now, w.bands);
	w.run = (seconds) => {
		for (let end = w.now + seconds; w.now < end;) {
			let looked = w.look;
			w.look = null;
			let link = {};
			if (w.up) {
				let c = filter(w.air[w.up.band] || [], (x) => x.bssid == w.up.bssid)[0];
				link[w.up.band] = c ? { up: true, bssid: c.bssid, signal: w.signal, path: R.rank([c], me, c.band)[0]?.path } : { up: false };
			}
			for (let x in R.step(w.st, { now: w.now, me, cable: w.cable, gateway: w.gateway, link, looked: looked, cands: looked ? w.air[looked] || [] : null })) {
				if (x.scan) { w.look = x.scan.band; w.scans = (w.scans || 0) + 1; }
				if (x.connect) { w.up = w.dead[x.connect.bssid] ? null : x.connect; push(w.log, sprintf('%d %s', w.now - 1000, x.connect.bssid)); }
				if (x.release) { if (w.up?.band == x.release) w.up = null; push(w.log, sprintf('%d release %s', w.now - 1000, x.release)); }
			}
			w.now += 5;
		}
		return w;
	};
	return w;
}
const gw5 = heard('gw', 40), a5 = heard('a', 30), gw24 = heard('gw', 40, null, '24');

print('--- over time\n');
let w = play({ air: { '5': [a5, gw5], '24': [gw24] } }).run(60);
is('connects to the best parent at the second tick', w.log, ['5 ' + gw5.bssid]);
is('linked', [w.st.phase, w.st.band], ['linked', '5']);

w.air['5'] = [a5];
w.log = [];
w.run(30);
is('parent gone: another 5 GHz parent within 15 s', [w.st.parent.id, w.st.band, length(w.log)], [ID.a, '5', 2]);

w = play({ air: { '5': [heard('a', 24)], '24': [gw24] } }).run(60);
w.air['5'] = [heard('a', 24), heard('gw', 25)];
w.log = []; w.run(900);
is('a slightly better parent is no reason to switch', w.log, []);
w.air['5'] = [heard('a', 15), heard('gw', 40)];
w.run(120);
is('a clearly better one is, but not at the first look', w.log, []);
w.run(120);
is('... after three looks', w.st.parent.id, ID.gw);

w = play({ air: { '5': [a5, gw5] } }).run(60);
w.gateway = false; w.log = []; w.run(10);
is('one missed answer changes nothing', w.log, []);
w.gateway = false; w.run(10); w.gateway = true; w.run(30);
is('the Gateway does not answer over this parent: next one', w.st.parent.id, ID.a);
w = play({ air: { '5': [a5, gw5] } }).run(60);
w.signal = -88; w.run(20); w.signal = -60; w.run(20);
is('too weak: next one', w.st.parent.id, ID.a);

w = play({ air: { '5': [gw5], '24': [gw24] } }).run(60);
w.air['5'] = []; w.log = []; w.run(50);
is('no 5 GHz parent: not on 2.4 GHz at once', filter(w.log, (x) => index(x, gw24.bssid) >= 0), []);
w.run(60);
is('2.4 GHz as the last resort', [w.st.band, w.st.phase, w.st.parent.id], ['24', 'linked', ID.gw]);
w.air['5'] = [gw5]; w.run(20);
is('5 GHz is back: one look is not enough', w.st.band, '24');
w.run(100);
is('... then back to 5 GHz', [w.st.band, w.st.phase], ['5', 'linked']);

w = play({ air: { '5': [gw5], '24': [gw24] } }).run(60);
w.air['5'] = []; w.run(15); w.air['5'] = [gw5]; w.run(40);
is('the only 5 GHz parent came back quickly: used again before 2.4 GHz', [w.st.band, w.st.phase], ['5', 'linked']);
for (let i = 0; i < 2; i++) { w.air['5'] = []; w.run(15); w.air['5'] = [gw5]; w.run(40); }
w.run(60);
is('it keeps dropping: 2.4 GHz', [w.st.band, w.st.phase], ['24', 'linked']);
w.run(300);
is('... and stays there while it is known as unstable', w.st.band, '24');

w = play({ air: { '5': [gw5], '24': [gw24] }, dead: { [gw5.bssid]: true } }).run(120);
is('a parent that refuses the connection is left out', [w.st.band, w.st.phase], ['24', 'linked']);
w = play({ air: { '5': [gw5, a5] }, dead: { [gw5.bssid]: true } }).run(60);
is('... and another 5 GHz parent comes first', w.st.parent.id, ID.a);

w = play({ air: { '5': [gw5], '24': [gw24] }, cable: true, gateway: false }).run(60);
is('with a cable the wireless link stands by', [w.st.phase, w.st.band], ['linked', '5']);
w.air['5'] = []; w.log = []; w.run(50);
is('... no 5 GHz any more: not on 2.4 GHz at once', filter(w.log, (x) => index(x, gw24.bssid) >= 0), []);
w.run(60);
is('... then 2.4 GHz, so a setup works where 5 GHz does not reach', [w.st.band, w.st.phase], ['24', 'linked']);
w.air['5'] = [gw5]; w.run(150);
is('... and back to 5 GHz', [w.st.band, w.st.phase], ['5', 'linked']);
w = play({ air: {}, cable: true }).run(300);
w.scans = 0; w.run(600);
is('nobody around while on the cable: about one look a minute', w.scans >= 8 && w.scans <= 14, true);

w = play({ air: {}, bands: ['5'] }).run(600);
is('nothing around: keeps looking, touches nothing', [w.st.phase, w.log], ['hunting', []]);

print(failed ? 'FAILED\n' : 'RULES OK\n');
exit(failed ? 1 : 0);
