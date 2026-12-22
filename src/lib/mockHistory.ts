// Mock of the flux.history rpcd helper (U-TD2) for the demo and tests: same methods, replies and
// refusals as openwrt/files/usr/libexec/rpcd/flux.history, over the mock's committed UCI tables.

type UciTable = Record<string, Record<string, unknown>>;
interface MockEntry {
  id: string;
  ts: number;
  user: string;
  page: string;
  kind: 'flux' | 'outside';
  configs: { name: string; before: string; after: string }[];
}

const NAME_RE = /^[a-z0-9_-]{1,64}$/;
const ID_RE = /^\d{1,12}-\d{1,4}$/;
const MAX_ENTRIES = 100;

const q = (v: unknown) => `'${String(v).replace(/'/g, `'\\''`)}'`;

/** UCI file text for one config table, like `uci export` writes it (sections in .index order). */
export function uciFileText(table: UciTable): string {
  const lines: string[] = [];
  const secs = Object.entries(table).sort(([, a], [, b]) => Number(a['.index'] ?? 0) - Number(b['.index'] ?? 0));
  for (const [name, s] of secs) {
    const anon = s['.anonymous'] === true || name.startsWith('@');
    lines.push(`config ${String(s['.type'] ?? 'section')}${anon ? '' : ` ${q(name)}`}`);
    for (const [k, v] of Object.entries(s)) {
      if (k.startsWith('.')) continue;
      if (Array.isArray(v)) for (const item of v) lines.push(`\tlist ${k} ${q(item)}`);
      else lines.push(`\toption ${k} ${q(v)}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function createMockHistory(
  uci: () => Record<string, UciTable>,
  now: () => number = () => Math.floor(Date.now() / 1000)
) {
  const entries: MockEntry[] = [];
  const last: Record<string, string> = {};
  let pending: Record<string, string> | null = null;
  const text = (name: string) => {
    const t = uci()[name];
    return t ? uciFileText(t) : null;
  };
  const newId = () => {
    const t = now();
    return `${t}-${entries.filter((e) => e.id.startsWith(`${t}-`)).length}`;
  };
  const push = (e: MockEntry) => {
    entries.push(e);
    while (entries.length > MAX_ENTRIES) entries.shift();
  };
  const cleanPage = (p: unknown) =>
    typeof p === 'string'
      ? p
          .replace(/[^A-Za-z0-9 _.,:()&/+-]/g, '')
          .trim()
          .slice(0, 64)
      : '';

  return {
    /** Demo seed: an entry as if made earlier (before/after given as tables). */
    seed(e: Omit<MockEntry, 'id'>): void {
      push({ ...e, id: newId() });
    },
    call(method: string, params: Record<string, unknown>): unknown {
      switch (method) {
        case 'begin': {
          const list = params.configs;
          if (
            !Array.isArray(list) ||
            !list.length ||
            list.length > 32 ||
            !list.every((n) => typeof n === 'string' && NAME_RE.test(n))
          )
            return { ok: false, error: 'invalid configs' };
          const snap: Record<string, string> = {};
          const outside: MockEntry['configs'] = [];
          for (const n of new Set(list as string[])) {
            const now = text(n);
            if (now === null) continue;
            snap[n] = now;
            const prev = last[n];
            if (prev !== undefined && prev !== now) outside.push({ name: n, before: prev, after: now });
            last[n] = now;
          }
          if (outside.length) push({ id: newId(), ts: now(), user: '', page: '', kind: 'outside', configs: outside });
          pending = snap;
          return { ok: true, outside: outside.length };
        }
        case 'record': {
          if (!pending) return { ok: false, error: 'nothing pending' };
          const snap = pending;
          pending = null;
          const changed: MockEntry['configs'] = [];
          for (const [n, before] of Object.entries(snap)) {
            const after = text(n);
            if (after === null) continue;
            last[n] = after;
            if (after !== before) changed.push({ name: n, before, after });
          }
          if (!changed.length) return { ok: true, id: null };
          const id = newId();
          push({ id, ts: now(), user: 'root', page: cleanPage(params.page), kind: 'flux', configs: changed });
          return { ok: true, id };
        }
        case 'list':
          return {
            entries: [...entries]
              .reverse()
              .map((e) => ({
                id: e.id,
                ts: e.ts,
                user: e.user,
                page: e.page,
                kind: e.kind,
                configs: e.configs.map((c) => c.name)
              }))
          };
        case 'get': {
          if (typeof params.id !== 'string' || !ID_RE.test(params.id)) return { ok: false, error: 'invalid id' };
          const e = entries.find((x) => x.id === params.id);
          if (!e) return { ok: false, error: 'not found' };
          return {
            ok: true,
            entry: { id: e.id, ts: e.ts, user: e.user, page: e.page, kind: e.kind },
            configs: e.configs
          };
        }
        default:
          throw Object.assign(new Error('METHOD_NOT_FOUND'), { code: 3 });
      }
    }
  };
}
