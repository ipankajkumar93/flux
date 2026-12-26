/**
 * One CSV cell. Device names come from the network, so text that a spreadsheet would run as a formula
 * (starts with `=`, `+`, `-`, `@`, tab or CR) gets a leading apostrophe. Plain numbers, with or without a
 * unit (`-55 dBm`), are left alone.
 */
export function csvCell(v: unknown): string {
  const s = String(v ?? '');
  const isNumber = /^[+-]?\d+(\.\d+)?( ?[A-Za-z%]+)?$/.test(s);
  const safe = !isNumber && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
