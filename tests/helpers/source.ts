// Source-scan tests read UI files through this. A component that was split (Phase 4, U-R5) reads as the
// component followed by its parts folder and the lib files that took its logic, so checks on "the Beacons
// screen" still cover the code that moved out of it.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Split component → folders (all .svelte inside) and files that now hold its code. */
export const SPLIT_PARTS: Record<string, string[]> = {
  'src/components/ApDetailPage.svelte': [
    'src/components/apDetail',
    'src/lib/apDetailTabs.ts',
    'src/lib/apWifi.ts',
    'src/components/WifiQrModal.svelte'
  ],
  'src/screens/Beacons.svelte': [
    'src/components/beacons',
    'src/lib/beaconsView.ts',
    'src/lib/beaconsJoin.ts',
    'src/lib/beaconsJoinRun.ts',
    'src/lib/beaconsLive.ts'
  ]
};

function readPart(root: string, rel: string): string[] {
  const abs = join(root, rel);
  if (!statSync(abs).isDirectory()) return [readFileSync(abs, 'utf8')];
  return readdirSync(abs)
    .filter((f) => f.endsWith('.svelte'))
    .sort()
    .map((f) => readFileSync(join(abs, f), 'utf8'));
}

export function readSource(rel: string): string {
  const root = process.cwd();
  const main = readFileSync(join(root, rel), 'utf8');
  const parts = (SPLIT_PARTS[rel] ?? []).flatMap((p) => readPart(root, p));
  return [main, ...parts].join('\n');
}
