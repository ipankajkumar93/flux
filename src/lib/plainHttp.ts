// Is this page open over plain HTTP, so that others on the network could read what is typed?

type Loc = Pick<Location, 'protocol' | 'hostname' | 'pathname'>;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isPlainHttp(loc: Loc | undefined = globalThis.location): boolean {
  return loc?.protocol === 'http:' && !LOOPBACK.has(loc.hostname);
}

/** The same page over HTTPS on the default port. */
export function httpsUrl(loc: Loc = globalThis.location): string {
  return `https://${loc.hostname}${loc.pathname}`;
}
