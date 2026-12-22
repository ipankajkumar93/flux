// Parser for UCI config file text (/etc/config/<name>, also `uci export` output). Used by the undo
// history (U-TD2) to turn a recorded config back into sections. Follows libuci's file syntax:
// `config <type> ['<name>']`, `option <key> '<value>'`, `list <key> '<value>'`, `package <name>` (export),
// comments, and values quoted with '…' or "…" (concatenated pieces, '\'' escapes) or left bare.

import { tr } from './i18n';

export interface UciFileSection {
  type: string;
  /** Section name; undefined for an anonymous section. */
  name: string | undefined;
  values: Record<string, string | string[]>;
}

/** Split a line into words like libuci: quotes group, adjacent pieces join, backslash escapes outside '…'. */
function words(line: string): { ok: true; words: string[] } | { ok: false; reason: string } {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '#' && !inWord) break;
    if (c === ' ' || c === '\t') {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
      continue;
    }
    inWord = true;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return { ok: false, reason: tr('uciText.unterminatedQuote', 'unterminated quote') };
      cur += line.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < line.length && line[j] !== '"'; j++) {
        if (line[j] === '\\' && j + 1 < line.length) j++;
        cur += line[j];
      }
      if (j >= line.length) return { ok: false, reason: tr('uciText.unterminatedQuote', 'unterminated quote') };
      i = j;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
    } else {
      cur += c;
    }
  }
  if (inWord) out.push(cur);
  return { ok: true, words: out };
}

/** Sections in file order. Throws on a line it does not understand (a restore must never guess). */
export function parseUciFile(text: string): UciFileSection[] {
  const out: UciFileSection[] = [];
  let cur: UciFileSection | null = null;
  text.split('\n').forEach((raw, n) => {
    const parsed = words(raw.trim());
    if (!parsed.ok) {
      throw new Error(tr('uciText.lineError', 'line {line}: {reason}', { line: n + 1, reason: parsed.reason }));
    }
    const w = parsed.words;
    if (!w.length) return;
    const [kw, a, b] = w;
    if (kw === 'package') return;
    if (kw === 'config' && a) {
      cur = { type: a, name: b || undefined, values: {} };
      out.push(cur);
    } else if (kw === 'option' && a && cur) {
      cur.values[a] = b ?? '';
    } else if (kw === 'list' && a && cur) {
      const prev = cur.values[a];
      cur.values[a] = [...(Array.isArray(prev) ? prev : []), b ?? ''];
    } else {
      throw new Error(tr('uciText.notUciLine', 'line {line}: not a UCI line', { line: n + 1 }));
    }
  });
  return out;
}
