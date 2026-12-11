// Shared UCI transaction guards and helpers for isolated Wi-Fi networks (Guest Wi-Fi & IoT Wi-Fi).
import { defaultUbusClient, type UbusClient } from './ubus';

export function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export function generateWifiPassphrase(): string {
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const special = '@#$%&+-_:=!';
  const all = lower + upper + digits;
  const b = crypto.getRandomValues(new Uint8Array(12));
  return [
    upper[b[0] % upper.length],
    lower[b[1] % lower.length],
    digits[b[2] % digits.length],
    special[b[3] % special.length],
    ...Array.from(b.slice(4), (v) => all[v % all.length])
  ].join('');
}

export async function runWifiNetTx(
  label: string,
  configs: string[],
  fn: () => Promise<void>,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  let external: Record<string, unknown[][]>;
  try {
    external = await client.findExternalUciChanges(configs);
  } catch {
    throw new Error(`Could not check for uncommitted changes made outside Flux, so ${label} settings were not changed. Try again.`);
  }
  const dirty = Object.keys(external);
  if (dirty.length) {
    throw new Error(
      `Pending uncommitted changes exist outside Flux (${dirty.join(', ')}). Review or revert them in LuCI before applying ${label} settings.`
    );
  }
  try {
    await fn();
    await client.uciApplyRollback();
  } catch (e) {
    for (const c of configs) await client.uciRevert(c).catch(() => {});
    throw e;
  }
}
