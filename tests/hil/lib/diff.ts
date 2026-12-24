// Phase 7 HIL: readable per-option diffs of /etc/config snapshots, so a row can assert exactly which
// options an action changed (and print them for review), not only that "something" changed.
import { sh } from './router';

/** Flat `config.section.option=value` lines from `uci show` (anonymous sections as uci prints them). */
export function uciFlat(ip: string, configs: string[] = []): Map<string, string> {
  const out = new Map<string, string>();
  const text = sh(ip, configs.length ? configs.map((c) => `uci -q show ${c}`).join('; ') : 'uci show');
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out.set(line.slice(0, i), line.slice(i + 1));
  }
  return out;
}

export interface UciDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

export function diffFlat(a: Map<string, string>, b: Map<string, string>): UciDiff {
  const d: UciDiff = { added: [], removed: [], changed: [] };
  for (const [k, v] of b) {
    if (!a.has(k)) d.added.push(`${k}=${v}`);
    else if (a.get(k) !== v) d.changed.push(`${k}: ${a.get(k)} -> ${v}`);
  }
  for (const k of a.keys()) if (!b.has(k)) d.removed.push(k);
  return d;
}

/** Hides secrets (keys, passwords, tokens) in printed diffs. */
export function redact(lines: string[]): string[] {
  return lines.map((l) => l.replace(/(\.(key|password|sae_password|private_key|preshared_key|token|sync_key|pin)\S*?[=:] ?)(.*)$/i, '$1<redacted>'));
}

export function printDiff(label: string, d: UciDiff): void {
  console.log(`--- ${label}: +${d.added.length} -${d.removed.length} ~${d.changed.length}`);
  for (const l of redact(d.added)) console.log(`  + ${l}`);
  for (const l of d.removed) console.log(`  - ${l}`);
  for (const l of redact(d.changed)) console.log(`  ~ ${l}`);
}
