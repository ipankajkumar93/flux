// A dynamic DNS provider for the DDNS rows, on R2: HTTPS on port 18443 with a certificate R1 trusts for the test. It
// writes down every update and answers what the test sets. "Its" DNS record is a host entry on R1 that the test changes
// after an update, as the provider would. The updater of ddns-scripts itself runs unchanged.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { AP, GW, sh, shIn, trySh, waitFor } from './router';

export const PROVIDER = 'hil-provider';
export const HOST = 'home.hil-ddns.example';
export const SEC = 'home_hil_ddns_example';
export const LOG = `/var/log/ddns/${SEC}.log`;
const DIR = '/tmp/hilddns';
const PORT = 18443;
const FILE = `/usr/share/ddns/custom/${PROVIDER}.json`;
const BUNDLE = '/etc/ssl/certs/ca-certificates.crt';
export interface Update {
  at: number;
  host: string;
  ip: string;
  user: string;
  token: string;
}

export function providerFile(there: boolean): void {
  if (!there) return void sh(GW, `rm -f ${FILE}`);
  sh(GW, 'mkdir -p /usr/share/ddns/custom');
  const url = `https://${AP}:${PORT}/cgi-bin/update?user=[USERNAME]&token=[PASSWORD]&hostname=[DOMAIN]&myip=[IP]`;
  shIn(GW, `cat > ${FILE}`, `${JSON.stringify({ name: PROVIDER, ipv4: { url, answer: 'good|nochg' } }, null, 1)}\n`);
}
export function serverUp(up: boolean): void {
  trySh(AP, `[ -s ${DIR}/pid ] && kill $(cat ${DIR}/pid); rm -f ${DIR}/pid; true`);
  if (up)
    sh(
      AP,
      `(uhttpd -f -s ${AP}:${PORT} -C ${DIR}/crt -K ${DIR}/key -h ${DIR}/www -x /cgi-bin >/dev/null 2>&1 & echo $! > ${DIR}/pid); sleep 1; kill -0 $(cat ${DIR}/pid)`
    );
}
export const answer = (text: string): void => void shIn(AP, `cat > ${DIR}/answer`, text);
/** What the public DNS says about the name. */
export function record(ip: string): void {
  shIn(GW, 'cat > /tmp/hosts/hilddns', `${ip} ${HOST}\n`);
  sh(GW, 'chmod 644 /tmp/hosts/hilddns; killall -HUP dnsmasq; sleep 1');
}

export async function openProvider(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'hil-ddns-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '2',
        '-subj',
        '/CN=hil-ddns',
        '-addext',
        `subjectAltName=IP:${AP}`
      ].concat(['-keyout', join(tmp, 'key'), '-out', join(tmp, 'crt')]),
      { stdio: 'ignore' }
    );
    sh(AP, `rm -rf ${DIR}; mkdir -p ${DIR}/www/cgi-bin; : > ${DIR}/log`);
    for (const f of ['key', 'crt']) shIn(AP, `cat > ${DIR}/${f}`, readFileSync(join(tmp, f), 'utf8'));
    shIn(
      AP,
      `cat > ${DIR}/www/cgi-bin/update; chmod 755 ${DIR}/www/cgi-bin/update`,
      `#!/bin/sh\necho "$(date +%s) $QUERY_STRING" >> ${DIR}/log\nprintf 'Content-Type: text/plain\\r\\n\\r\\n'\ncat ${DIR}/answer\n`
    );
    sh(GW, `[ -e /tmp/hil-ca.bak ] || cp -p ${BUNDLE} /tmp/hil-ca.bak`);
    shIn(GW, `cat >> ${BUNDLE}`, readFileSync(join(tmp, 'crt'), 'utf8'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  answer('good\n');
  serverUp(true);
  providerFile(true);
  record('192.0.2.1');
  const code = sh(GW, `curl -s -m 10 -o /dev/null -w '%{http_code}' https://${AP}:${PORT}/cgi-bin/update?probe; true`);
  expect(code, 'R1 reaches the provider and trusts it').toBe('200');
  forget();
}
export function closeProvider(): void {
  serverUp(false);
  trySh(AP, `rm -rf ${DIR}`);
  trySh(GW, `rm -f ${FILE} /tmp/hosts/hilddns; rmdir /usr/share/ddns/custom 2>/dev/null; killall -HUP dnsmasq; true`);
  sh(GW, `[ ! -s /tmp/hil-ca.bak ] || { cp -p /tmp/hil-ca.bak ${BUNDLE} && rm -f /tmp/hil-ca.bak; }`);
}
export const forget = (): void => void sh(AP, `: > ${DIR}/log`);
export const updates = (): Update[] =>
  sh(AP, `cat ${DIR}/log`)
    .split('\n')
    .filter((l) => l.includes('myip='))
    .map((l) => {
      const at = l.indexOf(' ');
      const q = new URLSearchParams(l.slice(at + 1));
      return {
        at: Number(l.slice(0, at)),
        host: q.get('hostname') ?? '',
        ip: q.get('myip') ?? '',
        user: q.get('user') ?? '',
        token: q.get('token') ?? ''
      };
    });
export async function nextUpdate(ms = 90_000): Promise<Update> {
  expect(await waitFor(() => updates().length > 0, ms, 1000), 'the provider gets an update').toBe(true);
  return updates()[0]!;
}
export const updaterRuns = (): boolean =>
  trySh(GW, `ps w | grep -q '[d]ynamic_dns_updater.sh.*${SEC}' && echo y`) === 'y';
