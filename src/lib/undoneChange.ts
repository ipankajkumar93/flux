// What a rollback leaves behind (HW-104). rpcd puts the config files back, but the undone edits stay staged in the
// session that made them, and the next save would find or repeat them. The browser is often out of contact just then
// (that is why the change was undone), so this keeps trying until the router really has nothing of it staged.
// It also remembers an open Keep window over a reload of the page.
import { errorCode } from './errors';
import { MOCK_ENABLED } from './mockUbus';
import { defaultUbusClient, type UbusClient } from './ubus';

/** Tests shorten these. */
export const UNDONE_TIMING = { everyMs: 5000, forMs: 15 * 60_000 };

const wait = (ms: number) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, Math.max(0, ms)) as unknown as { unref?: () => void };
    t.unref?.(); // node (tests): never keeps the process alive
  });

/** Drops the staged edits of these configs (all when none is named). False when the router did not do it. */
export async function dropStaged(client: UbusClient, configs: string[]): Promise<boolean> {
  let ok = true;
  for (const cfg of configs.length ? configs : [undefined]) {
    try {
      await client.uciRevert(cfg);
    } catch (e) {
      // NOT_FOUND (4) and NO_DATA (5): nothing is staged there.
      if (errorCode(e) !== 4 && errorCode(e) !== 5) ok = false;
    }
  }
  return ok;
}

/**
 * Drops them once the router's own timer has run out (`from`, ms) and it answers again. Before that a rollback would
 * bring them back. Stops when `stillWanted` says that a newer change has begun.
 */
export async function dropStagedWhenBack(
  client: UbusClient,
  configs: string[],
  from: number,
  stillWanted: () => boolean
): Promise<boolean> {
  const until = Math.max(from, Date.now()) + UNDONE_TIMING.forMs;
  await wait(from - Date.now());
  while (stillWanted() && Date.now() < until) {
    if (await dropStaged(client, configs)) return true;
    await wait(UNDONE_TIMING.everyMs);
  }
  return false;
}

const KEY = 'flux.keepWindow';
export interface KeepWindow {
  label: string;
  configs: string[];
  /** When the page's countdown ends, and when the router has surely undone the change (ms). */
  deadline: number;
  undoneBy: number;
}
/** The window belongs to one session: only that one may confirm it, and only there the edits are staged. */
const mine = () => (defaultUbusClient.getSession() || '').slice(0, 8);

export function rememberKeepWindow(w: KeepWindow): void {
  if (MOCK_ENABLED) return; // the demo forgets its changes on a reload
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...w, owner: mine() }));
  } catch {
    /* no storage: only the reload case is lost */
  }
}
export function forgetKeepWindow(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* no storage */
  }
}
export function rememberedKeepWindow(): KeepWindow | null {
  try {
    const w = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as (KeepWindow & { owner?: string }) | null;
    if (!w) return null;
    const good =
      w.owner !== '' &&
      w.owner === mine() &&
      typeof w.label === 'string' &&
      Array.isArray(w.configs) &&
      w.configs.every((c) => /^[\w-]+$/.test(c)) &&
      Number.isFinite(w.deadline) &&
      Number.isFinite(w.undoneBy);
    if (!good) forgetKeepWindow();
    return good ? w : null;
  } catch {
    return null;
  }
}
