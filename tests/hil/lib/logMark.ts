// "Nothing of this happened" from a router's log holds only while the log still reaches back to the start: it is a ring
// that forgets. A mark is written first, and reading fails when the mark is no longer there.
import { sh } from './router';

export function markLog(ip: string): string {
  const mark = `hil-mark-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  sh(ip, `logger ${mark}`);
  return mark;
}
/** The lines written since the mark. */
export function logSince(ip: string, mark: string): string[] {
  const lines = sh(ip, `logread | sed -n '/${mark}/,$p'`).split('\n');
  if (!lines[0]?.includes(mark)) throw new Error(`the log of ${ip} no longer reaches back to the start of the check`);
  return lines.slice(1);
}
export const countSince = (ip: string, mark: string, ...words: string[]): number =>
  logSince(ip, mark).filter((l) => words.every((w) => l.toLowerCase().includes(w.toLowerCase()))).length;
