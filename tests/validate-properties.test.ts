// Phase 6: property-based tests (fast-check) for the validators and the apk parsers. Each property
// must hold for every input fast-check can generate; a failure prints the smallest counterexample.
// fc.assert returns a Promise in fast-check 5: always await it, or a failure lands after the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import * as v from '../src/lib/validate';
import { parseSimulation, parseUpgradable, splitNameVersion } from '../src/lib/pkgUpdates';

const RUNS = { numRuns: 2000 };
const anyText = fc.oneof(fc.string(), fc.string({ unit: 'grapheme' }), fc.string({ unit: 'binary' }));
const octet = fc.integer({ min: 0, max: 255 });
const quad = fc.tuple(octet, octet, octet, octet).map((o) => o.join('.'));

test('no validator throws, whatever the input', async () => {
  const fns = Object.entries(v).filter(([, f]) => typeof f === 'function') as [string, (s: string) => unknown][];
  await fc.assert(
    fc.property(anyText, (s) => {
      for (const [name, f] of fns) {
        try {
          f(s);
        } catch (e) {
          throw Object.assign(new Error(`${name}(${JSON.stringify(s)}) threw ${String(e)}`), { cause: e });
        }
      }
    }),
    RUNS
  );
});

test('argv/UCI safety: accepted values never start with "-" and hold no whitespace, quotes or shell characters', async () => {
  const guards: Array<[string, (s: string) => boolean]> = [
    ['isPkgName', v.isPkgName],
    ['isHostnameOrIp', v.isHostnameOrIp],
    ['isIfname', v.isIfname],
    ['isUciSectionName', v.isUciSectionName],
    ['isMac', v.isMac],
    ['isDnsmasqServer', v.isDnsmasqServer],
    ['isIpv4', v.isIpv4],
    ['isIpv6', v.isIpv6],
    ['isCidr4', v.isCidr4],
    ['isCidr6', v.isCidr6],
    ['isPortOrRange', v.isPortOrRange],
    ['isLeaseTime', v.isLeaseTime]
  ];
  const hostile = fc.oneof(
    anyText,
    fc.constantFrom(
      '-x',
      '--allow-untrusted',
      'a b',
      'a;b',
      '$(id)',
      '`id`',
      'a|b',
      'a&b',
      "a'b",
      'a"b',
      'a\nb',
      'a\\b',
      '-1.2.3.4'
    )
  );
  await fc.assert(
    fc.property(hostile, (s) => {
      for (const [name, ok] of guards) {
        if (!ok(s)) continue;
        const t = s.trim();
        assert.ok(!t.startsWith('-'), `${name} accepted ${JSON.stringify(s)}`);
        assert.ok(!/[\s;|&$`'"\\<>(){}*?!]/.test(t), `${name} accepted ${JSON.stringify(s)}`);
      }
    }),
    RUNS
  );
});

test('isSafeUciText: accepted text has no control characters (a newline would split the config)', async () => {
  await fc.assert(
    fc.property(anyText, (s) => {
      const control = [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
      if (v.isSafeUciText(s)) assert.ok(!control && s.length <= 255);
    }),
    RUNS
  );
  await fc.assert(fc.property(fc.string(), fc.string(), (a, b) => !v.isSafeUciText(`${a}\n${b}`)));
});

test('IPv4: every dotted quad is accepted and round-trips; a leading zero is refused', async () => {
  await fc.assert(
    fc.property(quad, (ip) => {
      assert.ok(v.isIpv4(ip));
      const n = v.ip4ToInt(ip);
      assert.equal([24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.'), ip);
    }),
    RUNS
  );
  await fc.assert(
    fc.property(
      fc.tuple(octet, octet, octet),
      fc.integer({ min: 1, max: 99 }),
      (o, z) => !v.isIpv4(`${o.join('.')}.0${z}`)
    )
  );
});

test('netmasks: prefix -> mask -> prefix round-trips; non-contiguous masks are refused', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 32 }), (p) => {
      const m = v.prefixToMask(p);
      assert.ok(v.isNetmask(m));
      assert.equal(v.maskToPrefix(m), p);
    })
  );
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 0xffffffff }), (n) => {
      const contiguous = ((~n >>> 0) & ((~n >>> 0) + 1)) === 0;
      const ip = [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
      assert.equal(v.isNetmask(ip), contiguous);
    }),
    RUNS
  );
});

test('isCidr4 holds exactly for a valid address with a 0-32 prefix', async () => {
  await fc.assert(
    fc.property(quad, fc.integer({ min: 0, max: 99 }), (ip, p) => {
      assert.equal(v.isCidr4(`${ip}/${p}`), p <= 32);
    }),
    RUNS
  );
});

test('subnetsOverlap is symmetric, and every subnet overlaps itself', async () => {
  const mask = fc.integer({ min: 1, max: 32 }).map(v.prefixToMask);
  await fc.assert(
    fc.property(quad, mask, quad, mask, (a, ma, b, mb) => {
      assert.equal(v.subnetsOverlap(a, ma, b, mb), v.subnetsOverlap(b, mb, a, ma));
      assert.ok(v.subnetsOverlap(a, ma, a, ma));
    }),
    RUNS
  );
});

test('IPv6: fully written and compressed hex forms are accepted', async () => {
  const group = fc.integer({ min: 0, max: 0xffff }).map((n) => n.toString(16));
  await fc.assert(
    fc.property(
      fc.array(group, { minLength: 8, maxLength: 8 }),
      fc.integer({ min: 0, max: 7 }),
      fc.integer({ min: 1, max: 8 }),
      (g, at, len) => {
        assert.ok(v.isIpv6(g.join(':')));
        const cut = Math.min(len, 8 - at);
        const compressed = `${g.slice(0, at).join(':')}::${g.slice(at + cut).join(':')}`;
        assert.ok(v.isIpv6(compressed), compressed);
      }
    ),
    RUNS
  );
});

test('ports: a <= b in 1..65535 is a valid range; reversed or out of range is not', async () => {
  const port = fc.integer({ min: 1, max: 65535 });
  await fc.assert(
    fc.property(port, port, (a, b) => {
      assert.equal(v.isPortOrRange(`${a}-${b}`), a <= b);
      assert.equal(v.isPortOrRange(`${a}:${b}`), a <= b);
      assert.ok(v.isPortOrRange(String(a)));
    }),
    RUNS
  );
  await fc.assert(fc.property(fc.integer({ min: 65536, max: 99999 }), (p) => !v.isPortOrRange(String(p))));
});

test('SSID length is counted in UTF-8 bytes (emoji count as 4)', async () => {
  await fc.assert(
    fc.property(fc.string({ unit: 'grapheme', maxLength: 40 }), (s) => {
      const bytes = new TextEncoder().encode(s).length;
      assert.equal(v.isSsidValid(s), bytes >= 1 && bytes <= 32);
    }),
    RUNS
  );
});

test('VLAN ids and whole numbers: exactly the integers in range', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: -10, max: 5000 }), (n) => {
      assert.equal(v.isVlanId(n), n >= 1 && n <= 4094);
    }),
    RUNS
  );
  await fc.assert(fc.property(fc.double(), (d) => (!Number.isInteger(d) ? !v.isIntIn(String(d), -1e9, 1e9) : true)));
});

// ---- apk output parsers (U-PKG-UPDATES) ----
const pkgName = fc.stringMatching(/^[a-z][a-z0-9]{0,8}(-[a-z][a-z0-9]{0,6}){0,3}$/);
const version = fc
  .tuple(fc.nat(99), fc.nat(99), fc.option(fc.nat(9)), fc.option(fc.nat(20)))
  .map(([a, b, c, r]) => `${a}.${b}${c === null ? '' : '.' + c}${r === null ? '' : '-r' + r}`);

test('splitNameVersion recovers name and version from "name-version"', async () => {
  await fc.assert(
    fc.property(pkgName, version, (n, ver) => {
      assert.deepEqual(splitNameVersion(`${n}-${ver}`), { name: n, version: ver });
    }),
    RUNS
  );
});

test('parseUpgradable reads back every generated line and never throws on junk', async () => {
  await fc.assert(
    fc.property(
      pkgName,
      version,
      version,
      fc.constantFrom('feeds/packages/net/x', 'feeds/base/utils/x', 'feeds/luci/x'),
      (n, from, to, origin) => {
        const items = parseUpgradable(`${n}-${to} x86_64 {${origin}} (GPL-2.0) [upgradable from: ${n}-${from}]`);
        assert.equal(items.length, 1);
        assert.deepEqual([items[0]!.name, items[0]!.from, items[0]!.to, items[0]!.origin], [n, from, to, origin]);
      }
    ),
    RUNS
  );
  await fc.assert(
    fc.property(anyText, (s) => void parseUpgradable(s)),
    RUNS
  );
  await fc.assert(
    fc.property(anyText, (s) => void parseSimulation(s)),
    RUNS
  );
});
