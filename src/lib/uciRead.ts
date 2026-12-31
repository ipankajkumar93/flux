// Reading UCI, without anything that writes: this part is loaded with the first page.
import { getUciConfig, type UciSection } from './schemas';
import type { UbusClient } from './ubus';

export function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

/**
 * Read a whole UCI config for use INSIDE a write transaction (C-34). Only "config does not exist"
 * (ubus code 4) counts as empty; any other failure throws so the transaction reverts, instead of
 * a failed read being taken for "nothing there yet" and re-adding sections or clashing subnets.
 */
export async function readUciValues(client: UbusClient, config: string): Promise<Record<string, UciSection>> {
  try {
    return await getUciConfig(config, client);
  } catch (e) {
    if ((e as { code?: number } | null)?.code === 4) return {};
    throw e;
  }
}
