// The way back for rows that take a router out of its network, reset its Flux or restart it: everything Flux and the
// router's own settings consist of is packed on the router itself, and the router puts it back alone when the test does
// not do it in time. A second copy stays on the laptop (only for the user, outside the repository).
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { expect } from '@playwright/test';
import { SSH_OPTS, changedConfigs, configSnapshot, reachable, sh, shIn, trySh, uciChanges, waitFor } from './router';

const DIR = '/root/.hil-back';
const RUN = `#!/bin/sh
# Puts the packed settings back. Nothing is touched when the archive is not complete.
D=${DIR}
[ -e $D/etc.tgz ] && [ -e $D/files ] || exit 0
[ "$(md5sum < $D/etc.tgz)" = "$(cat $D/sum)" ] && tar -tzf $D/etc.tgz >/dev/null 2>&1 || exit 1
sum() { cat /etc/config/$1 2>/dev/null | md5sum; }
for c in network wireless firewall dhcp; do eval "was_$c='$(sum $c)'"; done
same() { eval "[ \\"\\$was_$1\\" = \\"$(sum $1)\\" ]"; }
for f in /etc/config/* /etc/rc.d/*; do grep -qxF "$f" $D/files || rm -f "$f"; done
rm -rf /etc/flux
tar -xzf $D/etc.tgz -C / || exit 1
rm -rf /var/run/rpcd/uci-*; rm -f /tmp/.uci/* /tmp/flux-mesh-*.json
rm -rf $D
/etc/init.d/cron restart; /etc/init.d/system reload; /etc/init.d/rpcd restart
same network || /etc/init.d/network reload
same wireless || wifi reload
for s in firewall dnsmasq odhcpd usteer umdns; do
  [ -x /etc/init.d/$s ] || continue
  if ! /etc/init.d/$s enabled; then /etc/init.d/$s stop; continue; fi
  case $s in
    firewall) same firewall && same network && continue ;;
    dnsmasq|odhcpd) same dhcp && same network && continue ;;
  esac
  /etc/init.d/$s restart
done
same wireless && same network || { sleep 15; [ ! -x /usr/libexec/flux/ap-revive.uc ] || ucode /usr/libexec/flux/ap-revive.uc watch; }
`;

const world = (ip: string) => sh(ip, 'md5sum < /etc/apk/world');
interface Saved {
  configs: Record<string, string>;
  world: string;
}
const saved = new Map<string, Saved>();

/** Packs the router and starts its own clock: after `minutes` it goes back by itself. */
export async function packRouter(ip: string, minutes: number): Promise<void> {
  expect(uciChanges(ip), `${ip} starts with nothing staged`).toBe('');
  expect(sh(ip, `[ -e ${DIR} ] && echo there || echo none`), `no test left ${ip} half-way`).toBe('none');
  saved.set(ip, { configs: configSnapshot(ip), world: world(ip) });
  try {
    shIn(
      ip,
      `umask 077; mkdir -p ${DIR}; cat > ${DIR}/run; cd /; ls -d /etc/config/* /etc/rc.d/* > ${DIR}/files; tar -czf ${DIR}/etc.tgz etc/config etc/rc.d etc/shadow etc/crontabs $([ -d etc/flux ] && echo etc/flux); md5sum < ${DIR}/etc.tgz > ${DIR}/sum`,
      RUN
    );
    const inside = sh(ip, `tar -tzf ${DIR}/etc.tgz`).split('\n');
    for (const f of ['network', 'wireless', 'flux', 'firewall', 'dhcp'])
      expect(inside, `${f} is in the archive of ${ip}`).toContain(`etc/config/${f}`);
    const dir = `${homedir()}/flux-router-rescue-hil`;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = `${dir}/${ip}.tgz`;
    writeFileSync(file, execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, `cat ${DIR}/etc.tgz`], { maxBuffer: 64e6 }));
    chmodSync(file, 0o600);
  } catch (e) {
    trySh(ip, `rm -rf ${DIR}`); // nothing was changed yet, and a rest would stop the next test
    throw e;
  }
  // A script of its own: while it sleeps, nothing on the router carries the name of the restore script.
  shIn(
    ip,
    `cat > ${DIR}/clock; sh ${DIR}/clock ${minutes * 60} </dev/null >/dev/null 2>&1 & echo $! > /tmp/hil-back.pid; true`,
    `sleep "$1"; exec sh ${DIR}/run\n`
  );
  const ticks =
    'p=$(cat /tmp/hil-back.pid); [ -n "$(pgrep -P $p)" ] && [ -e /root/.hil-back/run ] && echo yes || echo no';
  expect(await waitFor(() => trySh(ip, ticks) === 'yes', 15_000), `the clock of ${ip} runs`).toBe(true);
}

/** Puts the router back now and checks that it is as it was. */
export async function unpackRouter(ip: string): Promise<void> {
  const before = saved.get(ip);
  if (!before) return;
  expect(await waitFor(() => reachable(ip), 300_000, 5000), `${ip} answers`).toBe(true);
  // The clock goes first, but only while it still sleeps: a restore that has begun is left to finish.
  sh(
    ip,
    'p=$(cat /tmp/hil-back.pid 2>/dev/null); if [ -n "$p" ] && ! pgrep -f "[h]il-back/run" >/dev/null; then c=$(pgrep -P $p); kill $p $c 2>/dev/null; fi; rm -f /tmp/hil-back.pid; true'
  );
  const running = () => trySh(ip, 'pgrep -f "[h]il-back/run" >/dev/null && echo yes || echo no', 10_000);
  if (running() === 'no' && sh(ip, `[ -e ${DIR}/etc.tgz ] && echo there || echo none`) === 'there')
    trySh(ip, `(sh ${DIR}/run) >/tmp/hil-back.log 2>&1 &`, 20_000);
  // To its very end: after the files come the reloads and the check of the radios.
  const done = () => running() === 'no' && trySh(ip, `[ -e ${DIR} ] && echo there || echo none`, 10_000) === 'none';
  expect(await waitFor(done, 300_000, 4000), `${ip} unpacked its settings and reloaded them`).toBe(true);
  const same = () => reachable(ip) && changedConfigs(before.configs, configSnapshot(ip)).length === 0;
  expect(await waitFor(same, 120_000, 5000), `settings of ${ip} as before`).toBe(true);
  expect(changedConfigs(before.configs, configSnapshot(ip))).toEqual([]);
  expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  expect(world(ip), `packages of ${ip}`).toBe(before.world);
  trySh(ip, 'rm -f /tmp/hil-back.log');
  saved.delete(ip);
}

/** The port of the Gateway that a wired access point is on; without it the access point is gone from the network. */
export function cutCable(gw: string, port: string, seconds: number): void {
  if (!/^lan\d+$/.test(port)) throw new Error(`not a LAN port: ${port}`);
  sh(gw, `ip link set ${port} down; (sleep ${seconds}; ip link set ${port} up) >/dev/null 2>&1 & true`);
}
export const plugCable = (gw: string, port: string): string => sh(gw, `ip link set ${port} up; echo done`);

/** Flux of a router as after a reset: no role, no keys, no saved copies. Network, Wi-Fi and packages stay. */
export function forgetMesh(ip: string): void {
  sh(
    ip,
    `rm -f /etc/flux/mesh-key /etc/flux/mesh-keys.json /etc/flux/mesh-peers.json /etc/flux/mesh-removed.json; rm -rf /etc/flux/pre-adopt; rm -f /tmp/flux-mesh-*.json; uci -q delete flux.mesh; uci commit flux; /etc/init.d/rpcd restart; sleep 2; ubus call flux.mesh status >/dev/null; [ ! -x /etc/init.d/umdns ] || /etc/init.d/umdns restart; true`
  );
  expect(sh(ip, 'ubus call flux.mesh status | jsonfilter -e @.role'), `${ip} is standalone`).toBe('standalone');
}

/**
 * Watches that a router never takes an address that belongs to another one. If it does, the address is taken off at
 * once and the packed settings come back: two routers at one address would cut the laptop off. Needs packRouter().
 */
export function guardAddress(ip: string, foreign: string): { seen(): string; stop(): void } {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(foreign)) throw new Error(`bad address ${foreign}`);
  shIn(
    ip,
    `rm -f /tmp/hil-guard.seen; cat > ${DIR}/guard; sh ${DIR}/guard </dev/null >/dev/null 2>&1 & echo $! > /tmp/hil-guard.pid; true`,
    `while :; do
  if ip -4 addr show dev br-lan | grep -qF ' ${foreign}/'; then
    date +%s >> /tmp/hil-guard.seen
    ip addr flush dev br-lan
    exec sh ${DIR}/run
  fi
  ucode -e 'sleep(200)'
done
`
  );
  const alive = () => trySh(ip, 'kill -0 $(cat /tmp/hil-guard.pid) && echo alive') === 'alive';
  expect(alive(), 'the address guard runs').toBe(true);
  return {
    seen: () => {
      const s = sh(ip, 'cat /tmp/hil-guard.seen 2>/dev/null; true');
      return s || (alive() ? '' : 'the guard stopped');
    },
    stop: () =>
      void trySh(
        ip,
        'pgrep -f "[h]il-back/run" >/dev/null || kill $(cat /tmp/hil-guard.pid) 2>/dev/null; rm -f /tmp/hil-guard.*; true'
      )
  };
}
