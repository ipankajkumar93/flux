// Is a text private? What counts is listed in privacyList.ts. Names (Wi-Fi, devices, accounts) are learned from the
// router's own replies, so logs, messages and dialogs that repeat one are recognised too. They stay in memory in this
// tab only.
import { COMMON_NAMES, NAMED_OBJECTS, PRIVATE_FIELDS, PRIVATE_PATTERNS } from './privacyList';

const fields = new Set(Object.values(PRIVATE_FIELDS).flat());
const common = new Set(COMMON_NAMES);
const patterns = Object.values(PRIVATE_PATTERNS);
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const MAX_DEPTH = 10;
/** Far above any home network; keeps a scan of a busy building from slowing the page. */
const MAX_NAMES = 3000;

const names = new Set<string>();
const listeners = new Set<() => void>();
let nameMatcher: RegExp | null = null;

/** Calls `fn` after every router reply that was read; returns a function that stops it. */
export function onLearned(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function remember(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(remember);
  if (typeof value !== 'string') return;
  const name = value.trim().toLowerCase();
  if (!name || name === '*' || common.has(name) || names.has(name) || names.size >= MAX_NAMES) return;
  names.add(name);
  nameMatcher = null;
  // "printer.lan" is shown as "printer" in most places.
  if (name.endsWith('.lan')) remember(name.slice(0, -4));
}

function walk(value: unknown, key: string, depth: number): void {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const v of value) walk(v, '', depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  const named =
    MAC.test(key) ||
    NAMED_OBJECTS.withField.some((f) => typeof obj[f] === 'string') ||
    NAMED_OBJECTS.ofType.some((t) => obj['.type'] === t);
  if (named) {
    remember(obj.name);
    remember(obj.description);
  }
  for (const [k, v] of Object.entries(obj)) {
    if (fields.has(k)) remember(v);
    walk(v, k, depth + 1);
  }
}

/** Learns the private names in a router reply. */
export function learnNames(reply: unknown): void {
  walk(reply, '', 0);
  listeners.forEach((fn) => fn());
}

export function forgetNames(): void {
  names.clear();
  nameMatcher = null;
}

function matcher(): RegExp {
  if (nameMatcher) return nameMatcher;
  const alt = [...names]
    .filter((n) => n.length > 2)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  // Whole names only: "Attic" must not match inside "Atticus".
  nameMatcher = alt.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt.join('|')})(?![\\p{L}\\p{N}])`, 'iu') : /(?!)/;
  return nameMatcher;
}

/** Does this text contain anything from the privacy list? */
export function isPrivateText(text: string): boolean {
  if (text.trim().length < 2) return names.has(text.trim().toLowerCase());
  if (patterns.some((p) => p.test(text))) return true;
  return names.has(text.trim().toLowerCase()) || matcher().test(text);
}
