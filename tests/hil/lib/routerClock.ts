// Runs a router at another date for a while. Its time service is stopped meanwhile, and jobs of cron other than the ones
// a test adds are out, so nothing else acts on the wrong date. The router puts itself right after 15 minutes at most.
// Only dates in the past: a jump ahead would end every DHCP lease.
import { expect } from '@playwright/test';
import { sh, shIn } from './router';

const BACK = `#!/bin/sh
[ -e /tmp/hilclock.t ] || exit 0
read t u < /tmp/hilclock.t
rm -f /tmp/hilclock.t
date -s "@$((t + $(cut -d. -f1 /proc/uptime) - u))" >/dev/null
/etc/init.d/sysntpd start
`;

export function startOldClock(ip: string): void {
  shIn(ip, 'cat > /tmp/hilclock.sh', BACK);
  sh(
    ip,
    `echo "$(date +%s) $(cut -d. -f1 /proc/uptime)" > /tmp/hilclock.t; /etc/init.d/sysntpd stop; ( sleep 899; sh /tmp/hilclock.sh ) >/dev/null 2>&1 &`
  );
}
/** `utc` like 2026-12-25T22:00:30. */
export function setClock(ip: string, utc: string): void {
  const sec = Date.parse(`${utc}Z`) / 1000;
  if (!(sec * 1000 < Date.now())) throw new Error(`not in the past: ${utc}`);
  expect(sh(ip, `[ -e /tmp/hilclock.t ] && date -s @${sec} >/dev/null && echo set`), 'clock changed').toBe('set');
}
export function endOldClock(ip: string): void {
  sh(
    ip,
    `[ ! -e /tmp/hilclock.sh ] || sh /tmp/hilclock.sh; rm -f /tmp/hilclock.sh; pkill -f 'sleep 899' 2>/dev/null; true`
  );
  const off = Math.abs(Number(sh(ip, 'date +%s')) - Date.now() / 1000);
  expect(off, 'the router has the right time again').toBeLessThan(20);
  expect(sh(ip, 'pidof ntpd >/dev/null && echo runs || echo stopped'), 'time service').toBe('runs');
}
