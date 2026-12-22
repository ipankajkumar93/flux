// U-TD8b: the Access Map model must predict what real packets do. scripts/test/fw-checks.sh probes
// scripts/test/fw-fixture.uci with fw4 in an OpenWrt 25.12 container; this test runs the model on the
// same fixture and the same expectation table (scripts/test/fw-expect.txt).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildAccessMap, pathBetween } from '../src/lib/accessMap';
import type { UciSection } from '../src/lib/schemas';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** Minimal parser for `uci export` text: config/option/list lines with single-quoted values. */
function parseUci(text: string): Record<string, UciSection> {
  const out: Record<string, UciSection> = {};
  let cur: Record<string, unknown> | null = null;
  let anon = 0;
  const unq = (v: string) => v.replace(/^'(.*)'$/, '$1');
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(config|option|list)\s+(\S+)(?:\s+(.*))?$/);
    if (!m) throw new Error(`unparsed line: ${line}`);
    const [, kind, a, b] = m;
    if (kind === 'config') {
      const name = b ? unq(b) : `@${a}[${anon++}]`;
      cur = { '.type': a, '.index': Object.keys(out).length };
      out[name] = cur as UciSection;
    } else if (cur && kind === 'option') {
      cur[a!] = unq(b ?? '');
    } else if (cur && kind === 'list') {
      const prev = cur[a!];
      cur[a!] = [...(Array.isArray(prev) ? prev : []), unq(b ?? '')];
    }
  }
  return out;
}

interface Probe {
  from: string;
  ip: string;
  port: string;
  want: 'ALLOW' | 'BLOCK';
  mfrom: string;
  mto: string;
  check: string;
}
function probes(): Probe[] {
  return read('scripts/test/fw-expect.txt')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => {
      const [from, ip, port, want, mfrom, mto, ...rest] = l.trim().split(/\s+/);
      return {
        from: from!,
        ip: ip!,
        port: port!,
        want: want as Probe['want'],
        mfrom: mfrom!,
        mto: mto!,
        check: rest.join(' ')
      };
    });
}

test('fixture parses into the expected zones and the expectation table is well formed', () => {
  const fw = parseUci(read('scripts/test/fw-fixture.uci'));
  const m = buildAccessMap(fw);
  assert.deepEqual(m.wanZones, ['wan']);
  assert.deepEqual(m.zones.map((z) => z.name).sort(), ['guest', 'iot', 'lan']);
  const rows = probes();
  assert.ok(rows.length >= 15);
  for (const r of rows) {
    assert.ok(r.want === 'ALLOW' || r.want === 'BLOCK', `${r.from} ${r.ip}`);
    assert.ok(r.check === 'base' || r.check.startsWith('exc:'), r.check);
  }
  assert.ok(rows.some((r) => r.want === 'ALLOW') && rows.some((r) => r.want === 'BLOCK'));
});

test('model verdict matches every packet probe of the firewall packet test', () => {
  const m = buildAccessMap(parseUci(read('scripts/test/fw-fixture.uci')));
  for (const r of probes()) {
    const p = pathBetween(m, r.mfrom, r.mto);
    const label = `${r.from} -> ${r.ip}:${r.port} (${r.mfrom} -> ${r.mto}, ${r.check})`;
    assert.ok(p, `no model path for ${label}`);
    if (r.check === 'base') {
      assert.equal(p.allowed, r.want === 'ALLOW', label);
    } else {
      const name = r.check.slice(4);
      const e = p.exceptions.find((x) => x.name === name);
      assert.ok(
        e,
        `model lists no exception "${name}" for ${label}; has ${p.exceptions.map((x) => x.name).join(', ') || 'none'}`
      );
      assert.equal(e.allow, r.want === 'ALLOW', label);
      assert.notEqual(p.allowed, e.allow, `${label}: an exception must differ from the overall verdict`);
    }
  }
});
