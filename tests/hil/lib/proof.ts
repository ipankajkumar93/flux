// A row of the test sheet passes only when each of its cases (tests/hil/cases.json) was proven on every role the
// row names. Call proof() right after the check that proves a case: it counts when the whole test passes.
import { readFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { COLUMN, type Column } from './dut';
import { AP, uciGet } from './router';

const cases = JSON.parse(readFileSync('tests/hil/cases.json', 'utf8')) as Record<string, string[]>;
const ROLE: Record<Column, string> = { gw: 'Gateway', adopted: 'Adopted AP', monitored: 'Monitored AP' };

export type Role = 'Gateway' | 'Adopted AP' | 'Monitored AP' | 'Standalone';

export function proof(row: string, what: string, role: Role = ROLE[COLUMN] as Role): void {
  if (!cases[row]?.includes(what)) throw new Error(`${row}: "${what}" is not a case in tests/hil/cases.json`);
  test.info().annotations.push({ type: 'proof', description: `${row} :: ${what} :: ${role}` });
}

/** A row driven from the Gateway that also proves the access point (R2) in the mode it has right now. */
export function proofBoth(row: string, what: string): void {
  if (uciGet(AP, 'flux.mesh.role') !== 'agent') throw new Error(`${row}: R2 is not in the mesh`);
  proof(row, what, 'Gateway');
  proof(row, what, uciGet(AP, 'flux.mesh.mode') === 'monitor' ? 'Monitored AP' : 'Adopted AP');
}
