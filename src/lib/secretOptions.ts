// Options of `network` and `ddns` that are never read back into a browser (VPN-05, DDNS-04). The router's reader is
// openwrt/files/usr/libexec/rpcd/flux.config: keep its list the same (tests/secret-config.test.ts compares them).

export const SECRET_UCI_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  network: ['private_key', 'preshared_key', 'password', 'pin', 'auth_pass'],
  ddns: ['password']
};

/** In a section that was read: the names of the options that have a value but were left out. */
export const HIDDEN_OPTIONS = '.secrets';

const MASK = '••••••';

const secretsOf = (config: string): readonly string[] =>
  Object.entries(SECRET_UCI_OPTIONS).find(([name]) => name === config)?.[1] ?? [];

export const isSecretConfig = (config: unknown): config is string =>
  typeof config === 'string' && secretsOf(config).length > 0;

/** Is this option set on the router, although its value was not sent? */
export function hasHiddenOption(section: Record<string, unknown> | undefined, option: string): boolean {
  const names = section?.[HIDDEN_OPTIONS];
  return Array.isArray(names) && names.includes(option);
}

/** The section without its secret values, and with the names of the ones that were set. */
export function hideSecrets(config: string, section: Record<string, unknown>): Record<string, unknown> {
  const secret = secretsOf(config);
  const set = secret.filter((k) => k in section && section[k] !== '');
  const open = Object.fromEntries(Object.entries(section).filter(([k]) => !secret.includes(k)));
  return set.length ? { ...open, [HIDDEN_OPTIONS]: set } : open;
}

/** Rows of `uci changes` with the secret values replaced by dots. */
export function maskSecretChanges(config: string, ops: readonly unknown[][]): unknown[][] {
  const secret = secretsOf(config);
  return ops.map((e) => (e.length > 3 && secret.includes(String(e[2])) ? [e[0], e[1], e[2], e[3] ? MASK : ''] : e));
}
