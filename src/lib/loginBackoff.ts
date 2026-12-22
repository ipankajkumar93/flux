// Client-side login back-off (U-TD4a, TO_DO item 4, option a).
// UX-ONLY guard, NOT a security boundary: a caller hitting /ubus directly bypasses the browser.
// Slows repeated wrong-password retries after UbusError code 6 and survives page reload via sessionStorage.

export const LOGIN_BACKOFF_KEY = 'flux-login-backoff';
const MAX_WAIT_S = 30;

export interface BackoffState {
  fails: number;
  untilMs: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** In-memory stand-in when sessionStorage is missing or blocked (some privacy modes throw on access). */
const memory = new Map<string, string>();
const memoryStore: Store = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => void memory.set(k, v),
  removeItem: (k) => void memory.delete(k)
};

/** sessionStorage when usable, else the in-memory store, so the back-off holds for this visit either way. */
export function defaultStore(): Store {
  try {
    const s = globalThis.sessionStorage;
    if (!s) return memoryStore;
    s.getItem(LOGIN_BACKOFF_KEY);
    return s;
  } catch {
    return memoryStore;
  }
}

export function backoffSecondsFor(fails: number): number {
  if (!Number.isFinite(fails) || fails <= 0) return 0;
  return Math.min(MAX_WAIT_S, 2 ** Math.min(fails - 1, 5));
}

export function readBackoff(storage: Pick<Storage, 'getItem'> | undefined = defaultStore()): BackoffState {
  try {
    const raw = JSON.parse(storage?.getItem(LOGIN_BACKOFF_KEY) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return { fails: 0, untilMs: 0 };
    const r = raw as Record<string, unknown>;
    const fails = typeof r.fails === 'number' && Number.isFinite(r.fails) && r.fails > 0 ? Math.floor(r.fails) : 0;
    const untilMs = typeof r.untilMs === 'number' && Number.isFinite(r.untilMs) && r.untilMs > 0 ? r.untilMs : 0;
    return { fails, untilMs };
  } catch {
    return { fails: 0, untilMs: 0 };
  }
}

export function recordLoginFailure(
  nowMs = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = defaultStore()
): BackoffState {
  const prev = readBackoff(storage);
  const fails = prev.fails + 1;
  const waitS = backoffSecondsFor(fails);
  const next: BackoffState = { fails, untilMs: nowMs + waitS * 1000 };
  try {
    storage?.setItem(LOGIN_BACKOFF_KEY, JSON.stringify(next));
  } catch {
    // private mode / storage disabled: still return computed state for this visit
  }
  return next;
}

export function clearLoginBackoff(storage: Pick<Storage, 'removeItem'> | undefined = defaultStore()): void {
  try {
    storage?.removeItem(LOGIN_BACKOFF_KEY);
  } catch {
    // ignore storage errors
  }
}

/** Seconds left, never more than the longest wait (an edited stored value or a clock jump cannot lock the form). */
export function remainingSeconds(state: BackoffState, nowMs = Date.now()): number {
  const diff = state.untilMs - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.min(MAX_WAIT_S, Math.ceil(diff / 1000));
}
