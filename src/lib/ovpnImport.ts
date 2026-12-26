// S-31: an .ovpn file can make OpenVPN run commands, load libraries, include other files or write files,
// all as root. Flux refuses such files. Lines are split the way OpenVPN does it (options_parse.c
// parse_line), so quotes, backslashes, a `--` prefix and `setenv opt` cannot hide an option.

/** OpenVPN options an imported client profile may not use. */
const REFUSED = new Set([
  // run a command
  'up',
  'down',
  'route-up',
  'route-pre-down',
  'ipchange',
  'iproute',
  'dns-updown',
  'tls-verify',
  'tls-crypt-v2-verify',
  'auth-user-pass-verify',
  'client-connect',
  'client-disconnect',
  'client-crresponse',
  'learn-address',
  // load code or another file, or open a control socket
  'plugin',
  'pkcs11-providers',
  'engine',
  'config',
  'management',
  // write a file
  'log',
  'log-append',
  'status',
  'writepid',
  'replay-persist',
  'ifconfig-pool-persist',
  'tls-export-cert'
]);

const isSpace = (c: string): boolean => /[ \t\n\v\f\r]/.test(c);

/** Split one config line into its parameters, as OpenVPN does. */
function parseLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let state: 'start' | 'plain' | 'double' | 'single' = 'start';
  let escaped = false;
  for (const c of line) {
    if (!escaped && c === '\\' && state !== 'single') {
      escaped = true;
      continue;
    }
    if (state === 'start') {
      if (!isSpace(c)) {
        if (!escaped && (c === ';' || c === '#')) return out;
        if (!escaped && c === '"') state = 'double';
        else if (!escaped && c === "'") state = 'single';
        else {
          cur = c;
          state = 'plain';
        }
      }
    } else {
      const ends = !escaped && (state === 'plain' ? isSpace(c) : c === (state === 'double' ? '"' : "'"));
      if (ends) {
        out.push(cur);
        cur = '';
        state = 'start';
      } else cur += c;
    }
    escaped = false;
  }
  if (state !== 'start') out.push(cur);
  return out;
}

/**
 * Options in an .ovpn profile that Flux refuses, each once, in file order. Inline blocks (`<ca>`…) are
 * checked too rather than skipped: certificate lines never look like an option with a value.
 */
export function refusedOvpnOptions(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.replace(/^\uFEFF/, '').split('\n')) {
    let p = parseLine(line);
    if (p[0]?.startsWith('--')) p[0] = p[0].slice(2);
    while (p[0] === 'setenv' && p[1] === 'opt') p = p.slice(2);
    const name = p[0]?.replace(/^--/, '') ?? '';
    if (p.length > 1 && REFUSED.has(name)) found.add(name);
  }
  return [...found];
}
