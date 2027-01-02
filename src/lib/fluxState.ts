// Registry of every piece of state Flux owns or writes (U-TD7a). One source of truth for what must survive a
// firmware update: the sysupgrade keep list (U-TD7c1), heal-after-upgrade (U-TD7c2) and snapshots (U-TD7b)
// are built from it. Rule (user decision 2026-12-18): new Flux state lives under /etc/config/flux or /etc/flux/
// and is registered here; tests/flux-state.test.ts fails for an unregistered /etc/flux path or browser key.
//
// `kept` was VERIFIED with `sysupgrade -l` on an OpenWrt 25.12.6 x86_64 rootfs (2026-12-18):
//   'openwrt' = kept by OpenWrt's own keep rules (base-files keep.d: /etc/config/, /etc/crontabs/;
//               firewall4 keep.d: /etc/nftables.d/);
//   'no'      = lost on a normal sysupgrade today;
//   'n/a'     = volatile or browser-side (a router update does not touch it).

export type StateWhere = 'uci' | 'file' | 'dir' | 'browser-local' | 'browser-session';

export interface FluxStateEntry {
  /** Router path (a dir entry ends with '/') or browser storage key. */
  path: string;
  where: StateWhere;
  /** What it holds, in plain words. */
  holds: string;
  kept: 'openwrt' | 'no' | 'n/a';
  /** Must be back after a firmware update. */
  mustSurvive: boolean;
  /** Holds secrets: never in a read-only ACL, never logged; snapshots encrypt it. */
  secret?: boolean;
}

export const FLUX_STATE: readonly FluxStateEntry[] = [
  // ---- router: UCI (kept by OpenWrt) ----
  {
    path: '/etc/config/flux',
    where: 'uci',
    holds:
      'Beacons/mesh role, ids and join PIN; monitor and speed-test settings; HTTPS state; parental bandwidth limits',
    kept: 'openwrt',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/config/',
    where: 'dir',
    holds:
      'Standard OpenWrt configs Flux edits: parental pause/block rules and port forwards (firewall), reservations (dhcp), network, Wi-Fi, system',
    kept: 'openwrt',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/crontabs/root',
    where: 'file',
    holds: 'Flux-tagged cron lines (# flux-speedtest, # flux-wan-probe, # flux-reboot, # flux-wifisched, # flux-tzwatch, # flux-usage, # flux-autochan …)',
    kept: 'openwrt',
    mustSurvive: true
  },
  {
    path: '/var/run/flux-fw-rules.tz',
    where: 'file',
    holds: 'UTC offset the bedtime and schedule rules were built with; tz-watch rebuilds them when it changes (DST)',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/var/run/flux-fw-rules.fw4',
    where: 'file',
    holds: 'Present while the firewall holds device schedules; tz-watch then reloads it when the UTC offset changes',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/var/run/flux-fw-rules.starts',
    where: 'file',
    holds: 'With flow offloading on: when schedules start; tz-watch reloads the firewall then to end open connections',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/tmp/flux-fw-rules.err',
    where: 'file',
    holds: 'Why the last rebuild of table inet flux (People, bandwidth) failed; removed after a good run',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/tmp/flux-netled.json',
    where: 'file',
    holds: 'What the internet status light shows now (written by net-led.uc while it runs)',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/var/run/flux-netled.orig',
    where: 'file',
    holds: 'The lights as they were before the internet status light used them (given back when it stops)',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/etc/nftables.d/flux-bw.nft',
    where: 'file',
    holds:
      'Legacy parental bandwidth rules (removed by 90-flux in U-TD7bw; now built by /usr/libexec/flux/fw-rules.uc from flux.bw_limit)',
    kept: 'openwrt',
    mustSurvive: false
  },
  // ---- router: lost on update today → Flux keep list (U-TD7c1) ----
  {
    path: '/etc/flux/mesh-peers.json',
    where: 'file',
    holds: 'Beacons: adopted and monitored access points',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/mesh-removed.json',
    where: 'file',
    holds: 'Beacons: nodes removed from the mesh (kept out on rescan)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/mesh-keys.json',
    where: 'file',
    holds: 'Gateway: the pairing key of every access point (0600; U-PAIR)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/mesh-key',
    where: 'file',
    holds: 'Access point: its pairing key for the Gateway (0600; U-PAIR)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/pre-adopt/',
    where: 'dir',
    holds: 'Config copy taken before this router joined as an access point (restored on leave)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/restore-guard/',
    where: 'dir',
    holds: 'Settings from before a restore, kept until the router has checked its LAN (mesh-guard)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/restore-failed',
    where: 'file',
    holds: 'When mesh-guard last went back from restored settings that did not work',
    kept: 'no',
    mustSurvive: false
  },
  {
    path: '/etc/flux/history/',
    where: 'dir',
    holds: 'Undo history: copies of /etc/config files before and after each change (flux.history helper)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/snapshots/',
    where: 'dir',
    holds:
      'Configuration snapshots (last 5, 1 MB cap, hash-deduplicated; flux.snapshot helper) and peers/: the latest snapshot of up to 8 other mesh routers (1 MB cap)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/wan-history.json',
    where: 'file',
    holds: 'Internet outage history (only when "keep history on flash" is on)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/speed-history.json',
    where: 'file',
    holds: 'Speed test history (only when "keep history on flash" is on)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/usage/',
    where: 'dir',
    holds: 'Copies of the vnStat and nlbwmon totals (only when Usage History "Save across reboots" is on)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/netled-gateway',
    where: 'file',
    holds: 'Adopted AP: what the Gateway last said about the internet status light (off, blinking or steady, and the colours)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/heal-manifest.json',
    where: 'file',
    holds: 'Exact versions of Flux and optional packages installed before sysupgrade (U-TD7c2)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/heal-stash.tar.gz',
    where: 'file',
    holds: 'Flux program files saved at upgrade time; unpacked on first boot only if the new image has no Flux (U-TD7c2)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/heal-report.json',
    where: 'file',
    holds: 'Result of the last post-upgrade heal run (U-TD7c2)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/flux/alerts.secret',
    where: 'file',
    holds: 'Write-only ntfy and Telegram alert tokens (0600; U-TD6a)',
    kept: 'no',
    mustSurvive: true,
    secret: true
  },
  {
    path: '/etc/flux/known-macs.txt',
    where: 'file',
    holds: 'MAC addresses already seen for new-device alerts (U-TD6a)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/umdns/flux.json',
    where: 'file',
    holds: 'Beacons mDNS advertisement (rewritten by flux.mesh; kept so the AP stays discoverable before heal)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/apk/repositories.d/flux.list',
    where: 'file',
    holds: 'Flux package feed (needed to reinstall Flux after an update)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/apk/keys/flux.pem',
    where: 'file',
    holds: 'Flux feed signing key (needed to reinstall Flux after an update)',
    kept: 'no',
    mustSurvive: true
  },
  {
    path: '/etc/sysupgrade.conf',
    where: 'file',
    holds: 'Extra files to keep, edited on the Firmware screen (not listed by sysupgrade -l on 25.12.6 rootfs)',
    kept: 'no',
    mustSurvive: true
  },
  // ---- browser (a router update does not touch these) ----
  {
    path: 'flux-theme',
    where: 'browser-local',
    holds: 'Light/dark choice for this browser',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-privacy',
    where: 'browser-local',
    holds: 'Eye button in the top bar: private details shown or hidden',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-loading-shapes',
    where: 'browser-local',
    holds: 'Sizes of the cards per page, for "Loading…" on the next visit; nothing of what was in them',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-update-check-v1',
    where: 'browser-local',
    holds: 'Cache of the last Flux update check',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-fleet-updates-v1',
    where: 'browser-local',
    holds: 'Cache of Beacons update checks',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-mock-hostile',
    where: 'browser-local',
    holds: 'Demo build only: serve attack strings as router data (Phase 6 E2E)',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-zone-purpose',
    where: 'browser-local',
    holds: 'Legacy browser copy of Access Map zone purposes (imported once to flux.zone_purpose in U-TD9c)',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-session',
    where: 'browser-session',
    holds: 'Login session token',
    kept: 'n/a',
    mustSurvive: false,
    secret: true
  },
  {
    path: 'flux-rollback-pending',
    where: 'browser-session',
    holds: 'Apply-with-rollback in progress',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-login-backoff',
    where: 'browser-session',
    holds: 'Client-side login retry delay (UX-only back-off, U-TD4a)',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-known-aps',
    where: 'browser-local',
    holds: 'MAC addresses of access points this browser signed in to (ticked in advance next time)',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-beacon-sessions',
    where: 'browser-session',
    holds: 'Sessions on Beacons opened from this gateway',
    kept: 'n/a',
    mustSurvive: false,
    secret: true
  },
  {
    path: 'flux-beacon-trusted',
    where: 'browser-session',
    holds: 'Beacons trusted in this tab',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-missed-syncs',
    where: 'browser-session',
    holds: 'Access points that missed a Wi-Fi change',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-beacon-unproven',
    where: 'browser-session',
    holds: 'Routers signed in to by hand in this tab although they are not paired',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-beacon-allow-http',
    where: 'browser-session',
    holds: 'Beacons allowed over plain HTTP in this tab',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux-handoff-pending',
    where: 'browser-session',
    holds: 'Marks a handed-over session the router has not vouched for yet (S-22)',
    kept: 'n/a',
    mustSurvive: false
  },
  {
    path: 'flux_sid',
    where: 'browser-session',
    holds: 'One-time session hand-off in the URL fragment',
    kept: 'n/a',
    mustSurvive: false,
    secret: true
  }
];

const isRouter = (e: FluxStateEntry) => e.where === 'uci' || e.where === 'file' || e.where === 'dir';

/** Registry entry covering a router path (exact, or inside a registered directory). */
export function stateEntryFor(path: string): FluxStateEntry | undefined {
  return FLUX_STATE.find(
    (e) =>
      isRouter(e) &&
      (e.path === path || (e.path.endsWith('/') && (path.startsWith(e.path) || path === e.path.slice(0, -1))))
  );
}

/** Flux's own data folder. The keep list keeps it whole, so files added there later survive too. */
export const FLUX_DIR = '/etc/flux/';

/**
 * Router paths for the sysupgrade keep list (/lib/upgrade/keep.d/flux, U-TD7c1): everything that must survive
 * and OpenWrt does not keep, with all of /etc/flux/ collapsed into the folder itself.
 */
export function keepList(): string[] {
  const out: string[] = [];
  for (const e of FLUX_STATE) {
    if (!isRouter(e) || !e.mustSurvive || e.kept !== 'no') continue;
    const p = e.path.startsWith(FLUX_DIR) ? FLUX_DIR : e.path;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
