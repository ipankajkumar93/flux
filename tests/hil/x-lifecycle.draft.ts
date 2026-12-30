// Destructive lifecycle rows (stage x, user-approved: "apk uninstall/reinstall and sysupgrade (keep settings)").
// Run on R2 ONLY while it is STANDALONE (left the mesh); R1 (the Gateway, lab uplink) is never touched.
//   HIL_X_IP=192.168.1.2 npm run hil -- --project desktop --grep " X2 | X3 "
// Never factory reset, never firstboot. Every step logs.
//
// X2  apk uninstall + reinstall of the installed Flux packages (flux, flux-full, flux-mesh: whichever are
//     installed; never luci or base). Removal plan is simulated first and refused if it would remove any
//     base/LuCI package. While uninstalled the router keeps working: SSH, uhttpd, LuCI; network/dhcp/wireless
//     byte-exact; firewall byte-exact except the Flux include `flux_fw` (removed by design, flux postrm);
//     every file the Flux packages own is gone (/www/flux/index.html, ACLs, rpcd helpers); ubus flux.* gone;
//     no Flux cron tags; /etc/flux keeps everything except what the postrm scripts delete by design.
//     Reinstall (same world entries, same version from the router's signed Flux feed): UI served, browser
//     sign-in with the blank password, ubus flux.* back, apk world md5 + installed package list as before,
//     configs as before except the designed resets (flux.monitor/mesh/https rebuilt by uci-defaults,
//     flux_fw re-added, uhttpd flux-home default page dropped if it was set), /etc/flux kept files byte-exact,
//     nothing staged. A recovery copy of the .apk files is fetched to /tmp first; the row skips (before any
//     change) when the feed is unreachable or offers a newer version than the one installed.
// X3  sysupgrade -v (keeps settings) with the official 25.12.7 image the board already runs. Before flashing:
//     every keep.d/flux entry that exists is in `sysupgrade -l` (else the row fails without flashing). After:
//     R2 back at the same address, configs byte-exact, /etc/flux files back (runtime-updated ones may differ),
//     the Flux feed + key + sysupgrade.conf byte-exact, Flux UI served from the heal stash and sign-in works,
//     the designed heal (/lib/upgrade/flux.sh + /usr/libexec/flux/heal) reinstalls every Flux-listed package
//     that was installed (Flux ones at the same version), heal report "ok", ubus flux.* back, hostname, root
//     password state and Wi-Fi APs as before, nothing staged. Packages Flux does not list are logged, not
//     asserted (OpenWrt sysupgrade does not reinstall extra packages; that is not a Flux promise).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  GW,
  SSH_OPTS,
  sh,
  shIn,
  trySh,
  uciGet,
  uciChanges,
  waitFor,
  configSnapshot,
  changedConfigs,
  runningAps,
  uciEquivalent
} from './lib/router';
import { signIn } from './lib/ui';
import { firmwareImage } from './lib/firmware';
import { proof } from './lib/proof';

const X = process.env.HIL_X_IP ?? '192.168.1.2';
const KNOWN_HOSTS = (
  SSH_OPTS.find((o) => o.startsWith('UserKnownHostsFile=')) ?? '=tests/hil/.results/known_hosts'
).split('=')[1]!;
const IMG_RELEASE = '25.12.7';
const FLUX_PKGS = ['flux', 'flux-full', 'flux-mesh'];
// Files the postrm scripts delete on a true uninstall (openwrt/Makefile Package/flux/postrm + flux-mesh/postrm).
const POSTRM_REMOVES =
  /^\/etc\/flux\/(wan-history\.json|speed-history\.json|heal-manifest\.json|heal-report\.json|heal-stash\.tar\.gz|mesh-removed\.json|mesh-peers\.json|pre-adopt\/.*)$/;
// Cron tags the flux postrm removes.
const FLUX_CRON = /# flux-(wan-probe|speedtest|reboot|wifisched|snapshot|alerts-mesh|tzwatch)\b/;
// Flux sections of /etc/config/flux that postrm deletes and uci-defaults rebuild with defaults.
const FLUX_RESET_SECTIONS = /^config \S+ '?(monitor|mesh|https)'?\s*$/;
// Never removed by this row: a plan touching one of these is refused before anything changes. (apk only removes
// packages nothing in world needs, so the image's own packages are safe anyway; this is a second guard.)
const PROTECTED =
  /^(luci|base-files$|busybox$|uhttpd$|uhttpd-mod-ubus$|rpcd$|dropbear$|firewall4$|dnsmasq|odhcpd|netifd$|wpad|hostapd|apk|kmod-|kernel$|libc$|procd|ubus|uci$|fstools$|mtd$|openwrt-keyring$)/;
// Paths deploy.sh writes (orphans = files there that no package owns: left by an apk uninstall, logged).
const FLUX_PATHS =
  '/www/flux /www/flux-home.html /usr/libexec/rpcd/flux.* /usr/share/rpcd/acl.d/flux*.json /usr/libexec/flux /usr/share/flux /etc/hotplug.d/iface/99-flux-wan /etc/hotplug.d/dhcp/99-flux-newdev /lib/upgrade/flux.sh /lib/upgrade/keep.d/flux';

const log = (row: string, msg: string) => console.log(`${row} ${msg}`);
const rootPw = () => sh(X, `awk -F: '$1=="root"{print ($2==""?"empty":"set")}' /etc/shadow`).trim();
const worldMd5 = () => sh(X, 'md5sum /etc/apk/world | cut -c1-32');

/** HTTP status of a URL on the router from this host ('000' = no answer). https first, then http. */
function httpCode(path: string): string {
  for (const scheme of ['https', 'http']) {
    try {
      const code = execFileSync(
        'curl',
        ['-k', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10', `${scheme}://${X}${path}`],
        { encoding: 'utf8', timeout: 15_000 }
      ).trim();
      if (code !== '000') return code;
    } catch {
      /* try the next scheme */
    }
  }
  return '000';
}
const luciOk = () => ['200', '302', '403'].includes(httpCode('/cgi-bin/luci'));
const fluxServed = () => httpCode('/flux/index.html') === '200';

/** Installed packages, name -> version (apk 3 query, the same call /lib/upgrade/flux.sh uses; verified on 25.12.6). */
function installed(): Map<string, string> {
  const out = new Map<string, string>();
  let name = '';
  for (const line of sh(X, "apk query --fields name,version --installed '*' 2>/dev/null").split('\n')) {
    const t = line.trim();
    if (t.startsWith('Name: ')) name = t.slice(6).trim();
    else if (t.startsWith('Version: ') && name) {
      out.set(name, t.slice(9).trim());
      name = '';
    }
  }
  return out;
}
const pkgList = (m: Map<string, string>) =>
  [...m]
    .map(([n, v]) => `${n} ${v}`)
    .sort()
    .join('\n');

/** Files each installed package owns with apk's checksum (Z:Q1<base64 sha1>), from the installed db (P:/F:/R:/Z:
 * records). UNVERIFIED on apk 3.0.5: sanity-checked in X2 (flux must own /www/flux/index.html). */
function ownedFiles(): Map<string, { path: string; z: string }[]> {
  const out = new Map<string, { path: string; z: string }[]>();
  for (const block of sh(X, 'cat /lib/apk/db/installed', 120_000).split(/\n\s*\n/)) {
    let pkg = '';
    let dir = '';
    const files: { path: string; z: string }[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('P:')) pkg = line.slice(2);
      else if (line.startsWith('F:')) dir = line.slice(2);
      else if (line.startsWith('R:')) files.push({ path: `/${dir ? `${dir}/` : ''}${line.slice(2)}`, z: '' });
      else if (line.startsWith('Z:') && files.length) files[files.length - 1]!.z = line.slice(2);
    }
    if (pkg) out.set(pkg, files);
  }
  return out;
}

/** Owned files under /etc whose content differs from the package (apk keeps modified protected files on removal). */
function modifiedEtc(files: { path: string; z: string }[]): Set<string> {
  const etc = files.filter((f) => f.path.startsWith('/etc/') && f.z.startsWith('Q1'));
  if (!etc.length) return new Set();
  const sums = new Map<string, string>();
  for (const line of shIn(
    X,
    'while read -r f; do [ -f "$f" ] && sha1sum "$f"; done; true',
    etc.map((f) => f.path).join('\n') + '\n'
  ).split('\n')) {
    const m = /^([0-9a-f]{40})\s+(\S.*)$/.exec(line.trim());
    if (m) sums.set(m[2]!, Buffer.from(m[1]!, 'hex').toString('base64'));
  }
  return new Set(etc.filter((f) => sums.has(f.path) && sums.get(f.path) !== f.z.slice(2)).map((f) => f.path));
}

/** /etc/flux files -> md5 ('' map when the folder is missing). */
function etcFlux(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of sh(X, 'find /etc/flux -type f -exec md5sum {} + 2>/dev/null | sort -k2; true').split('\n')) {
    const m = /^([0-9a-f]{32})\s+(\S.*)$/.exec(line.trim());
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

/** UCI file text split into sections (each starts at a `config` line; the text before the first is its own part). */
function sections(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const line of text.split('\n')) {
    if (/^config\s/.test(line) && cur.length) {
      out.push(cur.join('\n'));
      cur = [];
    }
    cur.push(line);
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}
const headOf = (s: string) => s.split('\n')[0]!.trim();
const isFluxFw = (s: string) => /^config include '?flux_fw'?$/.test(headOf(s));
const fluxFwBlock = (fw: string) => sections(fw).find(isFluxFw) ?? '';
const withoutFluxFw = (fw: string) =>
  sections(fw)
    .filter((s) => !isFluxFw(s))
    .join('\n')
    .replace(/\n+$/, '');
const fluxKeptSections = (f: string) =>
  sections(f)
    .filter((s) => !FLUX_RESET_SECTIONS.test(headOf(s)))
    .join('\n')
    .replace(/\n+$/, '');

/** One readable line per differing config (secrets stay on the router side: only names + line counts). */
function describeDiff(a: Record<string, string>, b: Record<string, string>): string {
  return changedConfigs(a, b)
    .map((k) => {
      const la = new Set((a[k] ?? '').split('\n'));
      const lb = new Set((b[k] ?? '').split('\n'));
      const gone = [...la].filter((l) => !lb.has(l) && !/key|password|token|secret/i.test(l));
      const added = [...lb].filter((l) => !la.has(l) && !/key|password|token|secret/i.test(l));
      return `${k}: -[${gone.join(' | ')}] +[${added.join(' | ')}]`;
    })
    .join('\n  ');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  if (X === GW || X === '192.168.1.1')
    throw new Error(`HIL_X_IP=${X} is the Gateway (lab uplink): X2/X3 run on R2 only`);
  expect(trySh(X, 'true'), `${X} answers SSH`).not.toBeNull();
  const role = uciGet(X, 'flux.mesh.role');
  expect(['', 'standalone'], `${X} must be standalone (left the mesh); flux.mesh.role=${role}`).toContain(role);
  expect(uciChanges(X), 'start clean: nothing staged').toBe('');
  log(
    'X',
    `target ${X} (${sh(X, 'cat /proc/sys/kernel/hostname')}), ${sh(X, '. /etc/openwrt_release; echo "$DISTRIB_DESCRIPTION"')}`
  );
});

test(`@mutate @xlife X2 apk uninstall (router keeps working) + reinstall: Flux files/ubus gone and back, configs + world + /etc/flux as designed`, async ({
  page,
  browser
}) => {
  test.setTimeout(1_200_000);
  const R = 'X2';
  const inst0 = installed();
  const names = FLUX_PKGS.filter((n) => inst0.has(n));
  expect(names, 'flux is installed').toContain('flux');
  log(R, `installed Flux packages: ${names.map((n) => `${n} ${inst0.get(n)}`).join(', ')}`);
  const world0 = sh(X, 'cat /etc/apk/world');
  const worldMd50 = worldMd5();
  const specs = world0
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => names.includes(l.split(/[=<>~]/)[0]!));
  const addSpecs = specs.length ? specs : names;
  log(R, `world md5 ${worldMd50}; Flux world entries: ${specs.join(' ') || '(none: Flux came in as a dependency)'}`);

  // Feed check (before any change): the same version must come back, and a recovery copy is kept in RAM.
  const upd = trySh(X, 'apk update 2>&1', 180_000);
  log(R, `apk update: ${(upd ?? 'FAILED').split('\n').slice(-2).join(' / ')}`);
  test.skip(
    upd === null,
    'the router cannot reach its package feeds: a reinstall could not be done, nothing was changed'
  );
  const upg = sh(X, `apk list -u ${names.join(' ')} 2>/dev/null; true`).trim();
  test.skip(
    upg !== '',
    `the feed offers a newer Flux (${upg.replace(/\s+/g, ' ')}): a reinstall would not be the same version; nothing was changed`
  );
  // apk 3.0.5 `fetch` takes names only (`name=ver` → "unable to select package"): fetch by name, then require
  // the exact installed version's file (verified on R2, 2026-12-24).
  const fetched = trySh(
    X,
    `rm -rf /tmp/x2-apk && mkdir -p /tmp/x2-apk && apk fetch -o /tmp/x2-apk ${names.join(' ')} 2>&1 && ls /tmp/x2-apk`,
    180_000
  );
  log(R, `recovery copy in /tmp/x2-apk: ${(fetched ?? 'FAILED').replace(/\s+/g, ' ')}`);
  test.skip(
    fetched === null || names.some((n) => !(fetched ?? '').split(/\s+/).includes(`${n}-${inst0.get(n)}.apk`)),
    `the installed Flux version is not fetchable from the signed feed (no .apk to reinstall); nothing was changed`
  );

  // The removal plan: refuse before anything changes if it would take a base or LuCI package with it.
  const plan = sh(X, `apk del --simulate ${names.join(' ')} 2>&1; true`, 120_000);
  const removes = [...plan.matchAll(/\(\d+\/\d+\)\s+(?:Purging|Removing|Deleting|Uninstalling)\s+(\S+)/g)].map(
    (m) => m[1]!
  );
  log(R, `removal plan: ${removes.join(', ') || plan.replace(/\s+/g, ' ').slice(0, 300)}`);
  expect(removes.length, 'the simulated removal plan was readable').toBeGreaterThan(0);
  const bad = removes.filter((p) => !FLUX_PKGS.includes(p) && PROTECTED.test(p));
  expect(bad, 'apk del would not remove base/LuCI packages').toEqual([]);

  // Before.
  const cfg0 = configSnapshot(X);
  writeFileSync('tests/hil/.results/x2-config-before.json', JSON.stringify(cfg0, null, 1)); // manual restore copy (secrets: .results is git-ignored)
  const flux0 = etcFlux();
  const cron0 = sh(X, 'cat /etc/crontabs/root 2>/dev/null; true');
  const pw0 = rootPw();
  const ubus0 = sh(X, "ubus list 'flux.*' 2>/dev/null; true").split('\n').filter(Boolean).sort();
  const owned0 = ownedFiles();
  const fluxEntries = names.flatMap((n) => owned0.get(n) ?? []);
  const fluxOwned = fluxEntries.map((f) => f.path);
  expect(fluxOwned, 'apk installed db readable: flux owns /www/flux/index.html').toContain('/www/flux/index.html');
  const keptByApk = modifiedEtc(fluxEntries);
  const apkNew0 = sh(X, "find /etc -name '*.apk-new' 2>/dev/null; true").split('\n').filter(Boolean);
  const allOwned = new Set([...owned0.values()].flat().map((f) => f.path));
  const onRouter = sh(X, `find ${FLUX_PATHS} -type f 2>/dev/null; true`).split('\n').filter(Boolean);
  const orphans = onRouter.filter((f) => !allOwned.has(f));
  const orphanObjects = orphans
    .map((f) => /^\/usr\/libexec\/rpcd\/(flux\.[^/]+)$/.exec(f)?.[1])
    .filter((x): x is string => !!x);
  log(
    R,
    `before: ${fluxOwned.length} files owned by Flux packages; ${orphans.length} Flux-path files owned by no package (deploy.sh leftovers, stay after uninstall)${orphans.length ? `: ${orphans.slice(0, 12).join(' ')}` : ''}`
  );
  log(
    R,
    `before: owned /etc files modified vs their package (apk keeps these on removal): ${[...keptByApk].join(' ') || 'none'}`
  );
  log(
    R,
    `before: ubus ${ubus0.join(' ')}; /etc/flux ${flux0.size} files; root password ${pw0}; LuCI ${httpCode('/cgi-bin/luci')}; Flux ${httpCode('/flux/index.html')}`
  );
  const hadHome = /flux-home\.html/.test(uciGet(X, 'uhttpd.main.index_page'));
  const changedRedirect = names.includes('flux-full') && uciGet(X, 'flux.https.changed_redirect') === '1';
  const role0 = uciGet(X, 'flux.mesh.role');
  expect(luciOk(), 'LuCI served before').toBe(true);
  expect(fluxServed(), 'Flux served before').toBe(true);
  await signIn(page, X);
  log(R, 'before: Flux sign-in (blank password) works');

  let phaseErr: unknown = null;
  try {
    const del = sh(X, `apk del ${names.join(' ')} 2>&1`, 300_000);
    log(R, `apk del: ${del.replace(/\s+/g, ' ').slice(0, 600)}`);
    const inst1 = installed();
    expect(
      names.filter((n) => inst1.has(n)),
      'Flux packages removed'
    ).toEqual([]);
    const gonePkgs = [...inst0.keys()].filter((n) => !inst1.has(n)).sort();
    log(R, `packages removed: ${gonePkgs.join(', ')}`);
    expect(gonePkgs, 'exactly the simulated plan was removed').toEqual([...removes].sort());
    proof('X2', 'the removal takes no system or LuCI package with it', 'Gateway');

    // The router keeps working.
    expect(trySh(X, 'true'), 'SSH still works').not.toBeNull();
    expect(
      await waitFor(() => sh(X, 'pidof uhttpd >/dev/null && echo y || echo n') === 'y', 60_000),
      'uhttpd running'
    ).toBe(true);
    expect(await waitFor(luciOk, 60_000), 'LuCI still served').toBe(true);
    const cfg1 = configSnapshot(X);
    log(R, `after uninstall, configs changed: ${describeDiff(cfg0, cfg1) || 'none'}`);
    for (const c of ['network', 'dhcp', 'wireless'])
      expect(cfg1[c], `${c} byte-exact (Flux uninstall must not touch it)`).toBe(cfg0[c]);
    expect(withoutFluxFw(cfg1.firewall ?? ''), 'firewall byte-exact apart from the Flux include').toBe(
      withoutFluxFw(cfg0.firewall ?? '')
    );
    expect(fluxFwBlock(cfg1.firewall ?? ''), 'the Flux fw4 include is removed (postrm)').toBe('');
    if (!hadHome && !changedRedirect) expect(cfg1.uhttpd, 'uhttpd byte-exact').toBe(cfg0.uhttpd);
    if (hadHome)
      expect(uciGet(X, 'uhttpd.main.index_page'), 'flux-home default page dropped (postrm)').not.toMatch(/flux-home/);
    if (changedRedirect)
      expect(
        uciGet(X, 'uhttpd.main.redirect_https'),
        'HTTPS redirect Flux had turned on is turned off (flux-full postrm)'
      ).toBe('0');
    // apk also removes the dependencies only Flux pulled in (etherwake, umdns, usteer on 25.12.7) and with them their
    // UNMODIFIED default config files (a modified one is kept); those come back byte-exact with the reinstall below.
    const depDefaults = changedConfigs(cfg0, cfg1).filter(
      (c) =>
        cfg1[c] === undefined &&
        removes.some(
          (pkg) => !names.includes(pkg) && (owned0.get(pkg) ?? []).some((f) => f.path === `/etc/config/${c}`)
        )
    );
    if (depDefaults.length)
      log(R, `removed with their (unmodified) package by apk, back after reinstall: ${depDefaults.join(', ')}`);
    expect(
      changedConfigs(cfg0, cfg1).filter((c) => !['firewall', 'flux', 'uhttpd', ...depDefaults].includes(c)),
      'no other config file changed'
    ).toEqual([]);
    expect(fluxKeptSections(cfg1.flux ?? ''), '/etc/config/flux: sections other than monitor/mesh/https kept').toBe(
      fluxKeptSections(cfg0.flux ?? '')
    );
    for (const s of ['monitor', 'mesh', 'https']) expect(uciGet(X, `flux.${s}`), `flux.${s} removed (postrm)`).toBe('');

    proof('X2', 'while Flux is gone SSH, LuCI, network and Wi-Fi work unchanged', 'Gateway');
    // Flux itself is gone.
    const left = shIn(X, 'while read -r f; do [ -e "$f" ] && echo "$f"; done; true', fluxOwned.join('\n') + '\n');
    const leftFiles = left.split('\n').filter(Boolean);
    if (leftFiles.length) log(R, `owned files still present: ${leftFiles.join(' ')}`);
    expect(
      leftFiles.filter((f) => !keptByApk.has(f)),
      'every file the Flux packages owned is gone (except /etc files modified vs the package, which apk keeps)'
    ).toEqual([]);
    expect(httpCode('/flux/index.html'), 'Flux UI no longer served').not.toBe('200');
    expect(
      sh(X, 'ls /usr/share/rpcd/acl.d/flux.json /usr/share/rpcd/acl.d/flux-mesh-public.json 2>/dev/null; true'),
      'Flux rpcd ACL files gone'
    ).toBe('');
    const ubusLeft = await waitFor(() => {
      const l = sh(X, "ubus list 'flux.*' 2>/dev/null; true").split('\n').filter(Boolean);
      return l.every((o) => orphanObjects.includes(o)) ? l : null;
    }, 60_000);
    expect(
      ubusLeft,
      `ubus flux.* gone (only objects of unowned deploy.sh helpers may stay: ${orphanObjects.join(' ') || 'none'})`
    ).not.toBeNull();
    log(
      R,
      `after uninstall: ubus flux.* = ${(ubusLeft ?? []).join(' ') || 'none'}; leftover unowned files ${sh(X, `find ${FLUX_PATHS} -type f 2>/dev/null | wc -l; true`)}`
    );
    const cron1 = sh(X, 'cat /etc/crontabs/root 2>/dev/null; true');
    expect(
      cron1.split('\n').filter((l) => FLUX_CRON.test(l)),
      'no Flux cron lines'
    ).toEqual([]);
    log(
      R,
      `cron lines removed: ${
        cron0
          .split('\n')
          .filter((l) => FLUX_CRON.test(l))
          .join(' | ') || 'none'
      }`
    );
    const flux1 = etcFlux();
    for (const [f, md5] of flux0) {
      if (POSTRM_REMOVES.test(f)) expect(flux1.has(f), `${f} deleted by postrm`).toBe(false);
      else expect(flux1.get(f), `${f} kept byte-exact`).toBe(md5);
    }
    if (names.includes('flux-mesh'))
      expect(
        sh(X, 'ls /etc/umdns/flux.json 2>/dev/null; true'),
        '/etc/umdns/flux.json removed (flux-mesh postrm)'
      ).toBe('');
    expect(rootPw(), 'root password state unchanged').toBe(pw0);
    expect(uciChanges(X), 'nothing staged').toBe('');
    proof('X2', "Flux's files, methods, rights and cron lines are gone", 'Gateway');
  } catch (e) {
    phaseErr = e;
    log(R, 'uninstall checks FAILED: reinstalling before reporting');
  }

  // Reinstall the same world entries from the signed feed; the RAM copy is the fallback.
  const add = trySh(X, `apk add ${addSpecs.join(' ')} 2>&1`, 600_000);
  log(R, `apk add ${addSpecs.join(' ')}: ${(add ?? 'FAILED').replace(/\s+/g, ' ').slice(0, 600)}`);
  if (sh(X, 'apk info -e flux; true').trim() !== 'flux') {
    const fb = trySh(X, 'apk add /tmp/x2-apk/*.apk 2>&1', 600_000);
    log(R, `FALLBACK apk add /tmp/x2-apk/*.apk: ${(fb ?? 'FAILED').replace(/\s+/g, ' ').slice(0, 600)}`);
  }
  if (phaseErr) throw phaseErr;
  const inst2 = installed();
  expect(
    names.filter((n) => inst2.get(n) !== inst0.get(n)),
    'Flux packages back at the same version'
  ).toEqual([]);
  expect(pkgList(inst2), 'installed package list as before').toBe(pkgList(inst0));
  expect(worldMd5(), 'apk world md5 as before').toBe(worldMd50);
  expect(await waitFor(() => fluxServed(), 60_000), 'Flux UI served again').toBe(true);
  const ubus2 = await waitFor(() => {
    const l = sh(X, "ubus list 'flux.*' 2>/dev/null; true").split('\n').filter(Boolean).sort();
    return ubus0.every((o) => l.includes(o)) ? l : null;
  }, 90_000);
  expect(ubus2, `ubus flux.* back (${ubus0.join(' ')})`).not.toBeNull();
  expect(luciOk(), 'LuCI still served').toBe(true);

  // A dependency whose config Flux had modified (usteer) keeps it on removal; its reinstall then drops the package
  // default next to it as <name>.apk-new (apk's rule, as opkg's -opkg). Only the ones this row caused are removed.
  const apkNewNow = sh(X, "find /etc -name '*.apk-new' 2>/dev/null; true")
    .split('\n')
    .filter(Boolean)
    .filter((f) => !apkNew0.includes(f));
  if (apkNewNow.length) {
    log(R, `reinstall left package defaults beside modified configs (removed): ${apkNewNow.join(' ')}`);
    sh(X, `rm -f ${apkNewNow.join(' ')}`);
  }
  const cfg2 = configSnapshot(X);
  log(R, `after reinstall, configs changed vs before: ${describeDiff(cfg0, cfg2) || 'none'}`);
  for (const c of Object.keys(cfg0).filter((k) => !['firewall', 'flux', 'uhttpd'].includes(k)))
    expect(cfg2[c], `${c} byte-exact`).toBe(cfg0[c]);
  expect(Object.keys(cfg2).sort(), 'same config files').toEqual(Object.keys(cfg0).sort());
  expect(withoutFluxFw(cfg2.firewall ?? ''), 'firewall byte-exact apart from the Flux include').toBe(
    withoutFluxFw(cfg0.firewall ?? '')
  );
  const fw0 = fluxFwBlock(cfg0.firewall ?? '');
  if (fw0)
    expect(uciEquivalent(fluxFwBlock(cfg2.firewall ?? ''), fw0), 'Flux fw4 include back (90-flux), same options').toBe(
      true
    );
  if (hadHome)
    expect(
      uciGet(X, 'uhttpd.main.index_page'),
      'flux-home default page stays dropped (designed: the owner re-picks it)'
    ).not.toMatch(/flux-home/);
  else expect(cfg2.uhttpd, 'uhttpd byte-exact').toBe(cfg0.uhttpd);
  expect(fluxKeptSections(cfg2.flux ?? ''), '/etc/config/flux: other sections kept').toBe(
    fluxKeptSections(cfg0.flux ?? '')
  );
  if (role0) expect(uciGet(X, 'flux.mesh.role'), 'mesh role rebuilt (92-flux-mesh)').toBe(role0);
  expect(uciGet(X, 'flux.monitor.probe_enabled'), 'monitor defaults rebuilt (90-flux)').not.toBe('');
  if (names.includes('flux-full') && uciGet(X, 'uhttpd.main.listen_https'))
    expect(uciGet(X, 'flux.https.configured'), 'flux.https rebuilt (91-flux-https)').toBe('1');
  const flux2 = etcFlux();
  for (const [f, md5] of flux0) if (!POSTRM_REMOVES.test(f)) expect(flux2.get(f), `${f} kept byte-exact`).toBe(md5);
  const cron2 = sh(X, 'cat /etc/crontabs/root 2>/dev/null; true');
  expect(
    cron2
      .split('\n')
      .filter((l) => !FLUX_CRON.test(l))
      .join('\n'),
    'crontab: non-Flux lines as before'
  ).toBe(
    cron0
      .split('\n')
      .filter((l) => !FLUX_CRON.test(l))
      .join('\n')
  );
  expect(rootPw(), 'root password state unchanged').toBe(pw0);
  expect(uciChanges(X), 'nothing staged').toBe('');
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const p2 = await ctx.newPage();
  await signIn(p2, X);
  log(
    R,
    `after reinstall: Flux sign-in (blank password) works; ${(await p2.locator('.main h1').first().innerText()).trim()}`
  );
  proof('X2', 'installed again: same version, packages and world as before; sign-in works', 'Gateway');
  await ctx.close();
  log(R, `.apk-new files in /etc: ${sh(X, "find /etc -name '*.apk-new' 2>/dev/null; true") || 'none'}`);
  trySh(X, 'rm -rf /tmp/x2-apk');
  log(
    R,
    `R2 now runs the packaged Flux ${inst2.get('flux')} files: re-run scripts/hil/deploy.sh ${X} to return to the working tree`
  );
});

/** SSH probe that survives the reboot: on a changed host key, drop the old one from the harness known_hosts and retry next round. */
let hostKeyChanged = false;
function probe(cmd: string): string | null {
  try {
    return execFileSync('ssh', [...SSH_OPTS, `root@${X}`, cmd], {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trimEnd();
  } catch (e) {
    const err = String((e as { stderr?: unknown }).stderr ?? '');
    if (/IDENTIFICATION HAS CHANGED|Host key verification failed/.test(err)) {
      log('X3', `SSH host key of ${X} changed: removing the old entry from ${KNOWN_HOSTS}`);
      execFileSync('ssh-keygen', ['-R', X, '-f', KNOWN_HOSTS], { stdio: 'ignore' });
      hostKeyChanged = true;
    }
    return null;
  }
}

test(`@mutate @xlife X3 sysupgrade keep-settings (Flux keep.d): configs + /etc/flux + feed kept, Flux UI back, heal reinstalls Flux packages`, async ({
  page
}) => {
  test.setTimeout(2_400_000);
  const R = 'X3';
  // The tester names the image every run (tests/hil/lib/firmware.ts): never a stock default.
  const { path: IMG, bytes: img, sha } = firmwareImage();
  log(R, `image ${IMG} sha256 ${sha}`);
  const rel = sh(X, '. /etc/openwrt_release; echo "$DISTRIB_RELEASE"').trim();
  test.skip(rel !== IMG_RELEASE, `R2 runs ${rel}, not ${IMG_RELEASE}: this row reflashes the same release only`);
  expect(
    sh(
      X,
      '[ -f /lib/upgrade/flux.sh ] && [ -x /usr/share/flux/heal-trigger ] && [ -x /usr/libexec/flux/heal ] && echo y || echo n'
    ),
    'Flux sysupgrade hook + heal present'
  ).toBe('y');

  const inst0 = installed();
  const names = FLUX_PKGS.filter((n) => inst0.has(n));
  expect(names).toContain('flux');
  const wanted = sh(X, `grep -o '"[a-z0-9][a-z0-9.+_-]*": 1' /lib/upgrade/flux.sh | cut -d'"' -f2`)
    .split('\n')
    .filter(Boolean);
  const heal = wanted.filter((n) => inst0.has(n)).sort();
  log(
    R,
    `Flux heal list (from /lib/upgrade/flux.sh) installed now: ${heal.map((n) => `${n} ${inst0.get(n)}`).join(', ')}`
  );
  const upd = trySh(X, 'apk update 2>&1', 180_000);
  test.skip(
    upd === null,
    'the router cannot reach its package feeds: the designed heal could not reinstall Flux; not flashed'
  );
  const chk =
    trySh(
      X,
      `rm -rf /tmp/x3-chk && mkdir -p /tmp/x3-chk && apk fetch -o /tmp/x3-chk ${names.join(' ')} 2>&1; ls /tmp/x3-chk; rm -rf /tmp/x3-chk`,
      180_000
    ) ?? '';
  test.skip(
    names.some((n) => !chk.split(/\s+/).includes(`${n}-${inst0.get(n)}.apk`)),
    `the installed Flux version is not in the signed feed (${chk.replace(/\s+/g, ' ')}): heal could not pin it; not flashed`
  );

  // Before.
  const cfg0 = configSnapshot(X);
  writeFileSync('tests/hil/.results/x3-config-before.json', JSON.stringify(cfg0, null, 1));
  const world0 = sh(X, 'cat /etc/apk/world').split('\n').filter(Boolean);
  const pw0 = rootPw();
  const host0 = sh(X, 'cat /proc/sys/kernel/hostname');
  const role0 = uciGet(X, 'flux.mesh.role');
  const peers0 = sh(X, 'cat /etc/flux/mesh-peers.json 2>/dev/null; true');
  const aps0 = runningAps(X).split('\n').filter(Boolean).sort();
  const kept = '/etc/apk/repositories.d/flux.list /etc/apk/keys/flux.pem /etc/sysupgrade.conf';
  const keptMd50 = sh(X, `md5sum ${kept} 2>/dev/null; true`);
  const hostKeys0 = sh(X, 'md5sum /etc/dropbear/*host_key* 2>/dev/null; true');
  const ubus0 = sh(X, "ubus list 'flux.*' 2>/dev/null; true").split('\n').filter(Boolean).sort();
  const boot0 = sh(X, 'cat /proc/sys/kernel/random/boot_id');
  log(
    R,
    `before: host ${host0}; root password ${pw0}; APs ${aps0.join(', ')}; ubus ${ubus0.join(' ')}; world ${world0.length} entries`
  );

  // Upload the exact image to RAM and let the router check it.
  const memKb = Number(sh(X, "awk '/MemAvailable/{print $2}' /proc/meminfo"));
  expect(memKb * 1024, 'enough free RAM for the image (x2) + margin').toBeGreaterThan(
    img.length * 2 + 32 * 1024 * 1024
  );
  execFileSync('ssh', [...SSH_OPTS, `root@${X}`, 'cat > /tmp/x3-fw.bin'], { input: img, timeout: 300_000 });
  expect(sh(X, 'sha256sum /tmp/x3-fw.bin | cut -d" " -f1'), 'the router holds the exact image').toBe(sha);
  const t = trySh(X, 'sysupgrade -T /tmp/x3-fw.bin 2>&1 && echo X3-TEST-OK', 120_000);
  log(R, `sysupgrade -T: ${(t ?? 'FAILED').replace(/\s+/g, ' ').slice(0, 300)}`);
  if (!t?.includes('X3-TEST-OK')) {
    trySh(X, 'rm -f /tmp/x3-fw.bin');
    throw new Error('the router refused the image (sysupgrade -T): not flashed');
  }

  // keep.d/flux entries must be in the keep list, or nothing is flashed.
  const keepList = sh(X, 'sysupgrade -l 2>/dev/null', 120_000)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const keepD = sh(X, "grep -v '^#' /lib/upgrade/keep.d/flux | sed '/^$/d'").split('\n').filter(Boolean);
  const fluxFiles = sh(X, 'find /etc/flux -type f 2>/dev/null; true').split('\n').filter(Boolean);
  const missing: string[] = [];
  for (const e of keepD) {
    if (e.endsWith('/')) {
      for (const f of fluxFiles.filter((x) => x.startsWith(e))) if (!keepList.includes(f)) missing.push(f);
    } else if (sh(X, `[ -e '${e.replace(/'/g, '')}' ] && echo y || echo n`) === 'y' && !keepList.includes(e))
      missing.push(e);
  }
  log(
    R,
    `sysupgrade -l: ${keepList.length} files; keep.d/flux entries ${keepD.join(' ')}; missing ${missing.join(' ') || 'none'}`
  );
  if (missing.length || !keepList.includes('/etc/config/network')) {
    trySh(X, 'rm -f /tmp/x3-fw.bin');
    throw new Error(`keep list incomplete, NOT flashed: ${missing.join(' ') || '/etc/config/network'}`);
  }
  proof('X3', "the files Flux needs are on sysupgrade's keep list before anything is flashed", 'Gateway');
  const flux0 = etcFlux();

  // Flash (keeps settings: no -n). The SSH session ends when the router goes down.
  log(R, `flashing ${IMG} on ${X} with sysupgrade -v (keep settings)`);
  const out = trySh(X, 'sysupgrade -v /tmp/x3-fw.bin 2>&1', 120_000);
  log(R, `sysupgrade said: ${(out ?? '(session closed)').replace(/\s+/g, ' ').slice(0, 600)}`);
  const t0 = Date.now();
  expect(
    await waitFor(
      () => {
        const b = probe('cat /proc/sys/kernel/random/boot_id');
        return b !== null && b.trim() !== boot0.trim();
      },
      480_000,
      10_000
    ),
    'R2 came back with a new boot at the same address (8 min)'
  ).toBe(true);
  log(
    R,
    `back on SSH after ${Math.round((Date.now() - t0) / 1000)} s; uptime ${sh(X, 'cut -d. -f1 /proc/uptime')} s; host key changed: ${hostKeyChanged}`
  );
  expect(sh(X, '. /etc/openwrt_release; echo "$DISTRIB_RELEASE"').trim(), 'same release').toBe(IMG_RELEASE);

  // Flux UI from the heal stash, then the designed heal from the signed feed.
  expect(await waitFor(fluxServed, 300_000, 10_000), 'Flux UI served after the upgrade').toBe(true);
  log(
    R,
    `Flux served ${Math.round((Date.now() - t0) / 1000)} s after flashing; flux package now: ${sh(X, 'apk info -e flux; true') || 'not yet (stash files)'}`
  );
  const healed = await waitFor(
    () => {
      const r = trySh(X, 'cat /etc/flux/heal-report.json 2>/dev/null');
      return r &&
        /"status":\s*"ok"/.test(r) &&
        trySh(X, '[ -f /etc/flux/heal-manifest.json ] && echo y || echo n') === 'n'
        ? r
        : null;
    },
    900_000,
    15_000
  );
  log(
    R,
    `heal report: ${(healed ?? trySh(X, 'cat /etc/flux/heal-report.json 2>/dev/null; true') ?? '').replace(/\s+/g, ' ')}`
  );
  expect(healed, 'heal finished "ok" and removed its manifest (15 min)').not.toBeNull();
  const inst1 = installed();
  expect(
    heal.filter((n) => !inst1.has(n)),
    'every Flux-listed package that was installed is back'
  ).toEqual([]);
  expect(
    names.filter((n) => inst1.get(n) !== inst0.get(n)),
    'Flux packages at the same version'
  ).toEqual([]);
  const notBack = [...inst0.keys()].filter((n) => !inst1.has(n));
  log(
    R,
    `installed before but not after (not on the Flux heal list, not in the image; not a Flux promise): ${notBack.join(', ') || 'none'}`
  );
  const world1 = sh(X, 'cat /etc/apk/world').split('\n').filter(Boolean);
  const wname = (l: string) => l.split(/[=<>~]/)[0]!;
  expect(
    world0.filter((l) => heal.includes(wname(l)) && !world1.some((m) => wname(m) === wname(l))),
    'world entries of healed packages present'
  ).toEqual([]);
  log(
    R,
    `world: -[${world0.filter((l) => !world1.includes(l)).join(' ')}] +[${world1.filter((l) => !world0.includes(l)).join(' ')}]`
  );
  // HW-60: the heal puts apk world back: no Flux version pin, no dependency promoted to owner-installed.
  expect(
    world1.filter((l) => /^flux[a-z-]*[=<>~]/.test(l)),
    'Flux not pinned in world'
  ).toEqual([]);
  expect(
    world1.filter((l) => heal.includes(wname(l)) && !world0.some((m) => wname(m) === wname(l))),
    'no healed dependency added to world'
  ).toEqual([]);
  expect([...new Set(world1.map(wname))].sort(), 'world: the same names').toEqual(
    [...new Set(world0.map(wname))].sort()
  );
  proof('X3', 'Flux and the listed packages are back by themselves, world as before', 'Gateway');
  const ubus1 = await waitFor(() => {
    const l = sh(X, "ubus list 'flux.*' 2>/dev/null; true").split('\n').filter(Boolean).sort();
    return ubus0.every((o) => l.includes(o)) ? l : null;
  }, 120_000);
  expect(ubus1, `ubus flux.* back (${ubus0.join(' ')})`).not.toBeNull();

  // Settings kept.
  const cfg1 = configSnapshot(X);
  log(R, `configs changed by the upgrade: ${describeDiff(cfg0, cfg1) || 'none'}`);
  expect(changedConfigs(cfg0, cfg1), 'every /etc/config file byte-exact').toEqual([]);
  proof('X3', 'after the upgrade /etc/config is byte-exact', 'Gateway');
  const flux1 = etcFlux();
  const RUNTIME = /^\/etc\/flux\/(heal-[^/]+|wan-history\.json|speed-history\.json|mesh-peers\.json)$/;
  for (const [f, md5] of flux0) {
    if (RUNTIME.test(f)) {
      if (!/heal-/.test(f)) expect(flux1.has(f), `${f} kept`).toBe(true);
      if (flux1.get(f) !== md5) log(R, `${f} changed at runtime after boot (allowed)`);
    } else expect(flux1.get(f), `${f} kept byte-exact`).toBe(md5);
  }
  expect(sh(X, `md5sum ${kept} 2>/dev/null; true`), 'Flux feed, key and sysupgrade.conf byte-exact').toBe(keptMd50);
  const hostKeys1 = sh(X, 'md5sum /etc/dropbear/*host_key* 2>/dev/null; true');
  log(R, `dropbear host keys ${hostKeys1 === hostKeys0 ? 'kept' : 'CHANGED'}`);
  expect(sh(X, 'cat /proc/sys/kernel/hostname'), 'hostname').toBe(host0);
  expect(rootPw(), 'root password state').toBe(pw0);
  expect(
    await waitFor(
      () => JSON.stringify(runningAps(X).split('\n').filter(Boolean).sort()) === JSON.stringify(aps0),
      180_000,
      10_000
    ),
    `Wi-Fi APs as before (${aps0.join(', ')})`
  ).toBe(true);
  expect(luciOk(), 'LuCI served').toBe(true);
  expect(uciChanges(X), 'nothing staged').toBe('');
  await signIn(page, X);
  expect(uciGet(X, 'flux.mesh.role')).toBe(role0);
  expect(sh(X, 'cat /etc/flux/mesh-peers.json 2>/dev/null; true'), 'its list of access points').toBe(peers0);
  proof('X3', 'password, name and access points are as before; sign-in works', 'Gateway');
  log(
    R,
    `Flux sign-in (blank password) works after the upgrade; ${(await page.locator('.main h1').first().innerText()).trim()}`
  );
  log(
    R,
    `R2 now runs the packaged Flux ${inst1.get('flux')}: re-run scripts/hil/deploy.sh ${X} to return to the working tree`
  );
});
