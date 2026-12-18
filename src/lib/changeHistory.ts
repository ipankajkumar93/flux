// Undo history (U-TD2, TO_DO item 2): every apply Flux makes is recorded on the router by the
// flux.history rpcd helper (openwrt/files/usr/libexec/rpcd/flux.history); edits made outside Flux (LuCI,
// ssh) show up as their own entries. Undo stages the old content through the normal UCI layer, so it is
// reviewed in the changes bar and applied with rollback like any other edit.
//
// Recording never blocks an apply: a router without the helper (older Flux, a Beacon) just records nothing.
import { tr } from './i18n';
import { defaultUbusClient, registerApplyHooks, type UbusClient } from './ubus';
import { callChecked, getUciConfig, HistoryAck, HistoryGet, HistoryList, type UciSection } from './schemas';
import { parseUciFile, type UciFileSection } from './uciText';

export interface HistoryEntry {
  id: string;
  ts: number;
  user: string;
  page: string;
  kind: 'flux' | 'outside';
  configs: string[];
}
export interface HistoryDetail {
  entry: Omit<HistoryEntry, 'configs'>;
  configs: { name: string; before: string; after: string }[];
}

const HISTORY_ID = /^\d{1,12}-\d{1,4}$/;

// ---- recording --------------------------------------------------------------------------------------
let currentPage = '';
/** The page the user is on, recorded with each change (set by the shell on navigation). */
export function setHistoryPage(title: string): void {
  currentPage = title.slice(0, 64);
}

const quiet = { retries: 0 } as const;

/** Before an apply: the helper remembers the committed state (and logs outside edits). */
export async function historyBegin(configs: string[], client: UbusClient = defaultUbusClient): Promise<void> {
  await callChecked(HistoryAck, 'flux.history', 'begin', { configs }, quiet, client).catch(() => undefined);
}

/** After a confirmed (or plain) apply: one entry for the configs that changed. */
export async function historyRecord(client: UbusClient = defaultUbusClient, page = currentPage): Promise<void> {
  await callChecked(HistoryAck, 'flux.history', 'record', { page }, quiet, client).catch(() => undefined);
}

let installed = false;
/** Register begin/record around applies (called once by confirm.ts). */
export function installHistoryHooks(): void {
  if (installed) return;
  installed = true;
  registerApplyHooks('history', {
    before: (client, configs) => historyBegin(configs, client),
    afterPlain: (client) => historyRecord(client)
  });
}

// ---- reading ----------------------------------------------------------------------------------------
export async function listHistory(client: UbusClient = defaultUbusClient): Promise<HistoryEntry[]> {
  const r = await callChecked(HistoryList, 'flux.history', 'list', {}, {}, client);
  return (r.entries ?? [])
    .filter((e) => typeof e.id === 'string' && HISTORY_ID.test(e.id))
    .map((e) => ({
      id: e.id!,
      ts: e.ts ?? 0,
      user: e.user ?? '',
      page: e.page ?? '',
      kind: e.kind === 'outside' ? 'outside' : 'flux',
      configs: e.configs ?? []
    }));
}

export async function getHistoryDetail(id: string, client: UbusClient = defaultUbusClient): Promise<HistoryDetail> {
  if (!HISTORY_ID.test(id)) throw new Error(tr('history.badId', 'Unknown history entry.'));
  const r = await callChecked(HistoryGet, 'flux.history', 'get', { id }, {}, client);
  if (r.ok === false || !r.entry)
    throw new Error(r.error ?? tr('history.notFound', 'This entry is no longer in the history.'));
  return {
    entry: {
      id: r.entry.id ?? id,
      ts: r.entry.ts ?? 0,
      user: r.entry.user ?? '',
      page: r.entry.page ?? '',
      kind: r.entry.kind === 'outside' ? 'outside' : 'flux'
    },
    configs: (r.configs ?? []).map((c) => ({ name: c.name ?? '', before: c.before ?? '', after: c.after ?? '' }))
  };
}

// ---- line diff for display ----------------------------------------------------------------------------
export interface DiffRow {
  kind: 'same' | 'del' | 'add';
  text: string;
}
/** Line diff (LCS). Config files are small; past 2,000 lines each side it falls back to delete-all/add-all. */
export function lineDiff(before: string, after: string): DiffRow[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > 2000 || b.length > 2000) {
    return [...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: 'del', text: a[i++]! });
    else out.push({ kind: 'add', text: b[j++]! });
  }
  while (i < m) out.push({ kind: 'del', text: a[i++]! });
  while (j < n) out.push({ kind: 'add', text: b[j++]! });
  return out;
}

// ---- restore ------------------------------------------------------------------------------------------
export type RestoreOp =
  | { op: 'delete'; section: string }
  | { op: 'set'; section: string; values: Record<string, string | string[]> }
  | { op: 'unset'; section: string; option: string }
  | { op: 'add'; key: string; type: string; name: string | undefined; values: Record<string, string | string[]> }
  | { op: 'order'; sections: string[] };

const same = (x: unknown, y: string | string[]) =>
  Array.isArray(y)
    ? Array.isArray(x) && x.length === y.length && x.every((v, i) => String(v) === y[i])
    : !Array.isArray(x) && String(x) === y;
const optionsOf = (s: UciSection) => Object.keys(s).filter((k) => !k.startsWith('.'));
/** `@type[n]` is the extended name of an anonymous section (never a real section name). */
const isAnon = (name: string, s: UciSection) => s['.anonymous'] === true || name.startsWith('@');

const contentKey = (values: Record<string, unknown>) =>
  JSON.stringify(
    Object.entries(values)
      .filter(([k]) => !k.startsWith('.'))
      .map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)])
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  );

/**
 * Pairs old anonymous sections with current ones of the same type: unchanged sections first (longest
 * common run, so deleting one rule does not shift every later rule), then the rest in order between them.
 * Returns old index → current section name.
 */
function matchAnonymous(
  old: UciFileSection[],
  current: Record<string, UciSection>,
  anonByType: Map<string, string[]>
): Map<number, string> {
  const out = new Map<number, string>();
  for (const [type, curNames] of anonByType) {
    const olds = [...old.entries()].filter(([, w]) => w.name === undefined && w.type === type).map(([i]) => i);
    const a = olds.map((i) => contentKey(old[i]!.values));
    const b = curNames.map((n) => contentKey(current[n]!));
    const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    // walk the common run; between two anchors, pair leftovers in order
    let i = 0;
    let j = 0;
    let gapA: number[] = [];
    let gapB: number[] = [];
    const flush = () => {
      gapA.forEach((x, k) => {
        if (k < gapB.length) out.set(olds[x]!, curNames[gapB[k]!]!);
      });
      gapA = [];
      gapB = [];
    };
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        flush();
        out.set(olds[i]!, curNames[j]!);
        i++;
        j++;
      } else if (j >= b.length || (i < a.length && dp[i + 1]![j]! >= dp[i]![j + 1]!)) gapA.push(i++);
      else gapB.push(j++);
    }
    flush();
  }
  return out;
}

/**
 * Smallest set of staged edits that turns `current` (from `uci get`) back into `old` (parsed file text).
 * Named sections match by name; anonymous ones by type and content (their generated names change when
 * their options change; see matchAnonymous). Section order is restored too (firewall rules depend on it).
 */
export function planRestore(old: UciFileSection[], current: Record<string, UciSection>): RestoreOp[] {
  const ops: RestoreOp[] = [];
  const cur = Object.entries(current).sort(([, x], [, y]) => (x['.index'] ?? 0) - (y['.index'] ?? 0));
  const anonByType = new Map<string, string[]>();
  for (const [name, s] of cur)
    if (isAnon(name, s)) anonByType.set(s['.type'] ?? '', [...(anonByType.get(s['.type'] ?? '') ?? []), name]);
  const used = new Set<string>();
  const desired: string[] = [];
  let adds = 0;

  const sync = (section: string, have: UciSection, want: UciFileSection) => {
    const changed: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(want.values)) if (!same(have[k], v)) changed[k] = v;
    if (Object.keys(changed).length) ops.push({ op: 'set', section, values: changed });
    for (const k of optionsOf(have)) if (!(k in want.values)) ops.push({ op: 'unset', section, option: k });
  };
  const add = (want: UciFileSection) => {
    const key = `new:${adds++}`;
    ops.push({ op: 'add', key, type: want.type, name: want.name, values: want.values });
    desired.push(key);
  };

  const anonMatch = matchAnonymous(old, current, anonByType);
  for (const [oi, want] of old.entries()) {
    if (want.name !== undefined) {
      const have = current[want.name];
      if (have && !isAnon(want.name, have) && have['.type'] === want.type) {
        used.add(want.name);
        desired.push(want.name);
        sync(want.name, have, want);
      } else {
        // a section of another type under this name (or an anonymous one) is left unused, so it is
        // deleted before the add below
        add(want);
      }
      continue;
    }
    const match = anonMatch.get(oi);
    if (match) {
      used.add(match);
      desired.push(match);
      sync(match, current[match]!, want);
    } else {
      add(want);
    }
  }
  const deletes = cur.filter(([name]) => !used.has(name)).map(([name]) => name);
  // deletes first, so a re-added named section never collides with the one it replaces
  const final: RestoreOp[] = [...deletes.map((section) => ({ op: 'delete' as const, section })), ...ops];
  const after = [...cur.map(([n]) => n).filter((n) => used.has(n)), ...desired.filter((d) => d.startsWith('new:'))];
  if (after.join('\n') !== desired.join('\n')) final.push({ op: 'order', sections: desired });
  return final;
}

/** Stage `ops` on `config`; returns how many edits were staged. Throws on the first refused edit. */
export async function stageRestore(
  config: string,
  ops: RestoreOp[],
  client: UbusClient = defaultUbusClient
): Promise<number> {
  const names = new Map<string, string>();
  for (const o of ops) {
    if (o.op === 'delete') await client.uciDelete(config, o.section);
    else if (o.op === 'unset') await client.uciDelete(config, o.section, o.option);
    else if (o.op === 'set') await client.uciSet(config, o.section, o.values);
    else if (o.op === 'add') names.set(o.key, (await client.uciAdd(config, o.type, o.name, o.values)).section);
    else
      await client.uciOrder(
        config,
        o.sections.map((s) => names.get(s) ?? s)
      );
  }
  return ops.length;
}

/** Undo one entry: stage each config back to its "before" text. Nothing is applied here. */
export async function undoEntry(detail: HistoryDetail, client: UbusClient = defaultUbusClient): Promise<number> {
  const plans: { name: string; ops: RestoreOp[] }[] = [];
  // parse and plan everything first, so a config that cannot be read stages nothing at all
  for (const c of detail.configs) {
    const current = await getUciConfig(c.name, client);
    plans.push({ name: c.name, ops: planRestore(parseUciFile(c.before), current) });
  }
  let n = 0;
  for (const p of plans) n += await stageRestore(p.name, p.ops, client);
  return n;
}
