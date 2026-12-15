// U-R4a guard: fixed addresses and router-call timeouts live in src/lib/defaults.ts only. A new IPv4 literal
// in code (comments excepted) or a numeric `timeoutMs:` / callBatch timeout fails this test. mockUbus.ts is
// the test fixture and is exempt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LAN_IP } from '../src/lib/apMode';
import { DEFAULT_TRACK_IPS } from '../src/lib/dualwan';
import { DNS_ONLY_IPS } from '../src/lib/monitor';
import { DNS_PRESETS } from '../src/lib/lan';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return sources(p);
    return /\.(ts|svelte)$/.test(d.name) ? [p] : [];
  });
}

const EXEMPT = /(mockUbus|defaults)\.ts$/;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;
// A quoted IPv4 address (optionally with a /prefix): labels like "Cloudflare (1.1.1.1)" are not quoted literals.
const IP_LITERAL = /['"`]\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(\/\d+)?['"`]/;
// Protocol constants, not configuration: the default route and loopback.
const PROTOCOL = /['"`](0\.0\.0\.0(\/0)?|127\.0\.0\.1)['"`]/g;
const TIMEOUT_LITERAL = /timeoutMs:\s*[\d_]+\b|callBatch\([^)]*,\s*[\d_]+\s*\)/;

function offenders(re: RegExp): string[] {
  const out: string[] = [];
  for (const file of sources('src')) {
    if (EXEMPT.test(file)) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (!COMMENT.test(line) && re.test(line.replace(PROTOCOL, ''))) out.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }
  return out;
}

test('no IPv4 literals outside src/lib/defaults.ts', () => {
  assert.deepEqual(offenders(IP_LITERAL), []);
});

test('no numeric router-call timeouts outside src/lib/defaults.ts', () => {
  assert.deepEqual(offenders(TIMEOUT_LITERAL), []);
});

test('moved constants keep their values', () => {
  assert.equal(DEFAULT_LAN_IP, '192.168.1.1');
  assert.deepEqual(DEFAULT_TRACK_IPS, ['8.8.8.8', '1.1.1.1']);
  assert.deepEqual([...DNS_ONLY_IPS].sort(), ['1.0.0.1', '1.1.1.1', '8.8.4.4', '8.8.8.8', '9.9.9.9']);
  assert.deepEqual(
    DNS_PRESETS.map((p) => p.servers),
    [
      [],
      ['1.1.1.1', '1.0.0.1'],
      ['9.9.9.9', '149.112.112.112'],
      ['8.8.8.8', '8.8.4.4'],
      ['94.140.14.14', '94.140.15.15']
    ]
  );
});
