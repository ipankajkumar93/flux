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
    holds: 'Flux-tagged cron lines (# flux-speedtest, # flux-wan-probe, # flux-reboot …)',
    kept: 'openwrt',
    mustSurvive: true
  },
  {
    path: '/etc/nftables.d/flux-bw.nft',
    where: 'file',
    holds: 'Parental bandwidth limit rules (moves to a firewall include in U-TD7bw)',
    kept: 'openwrt',
    mustSurvive: true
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
    path: '/etc/flux/pre-adopt/',
    where: 'dir',
    holds: 'Config copy taken before this router joined as an access point (restored on leave)',
    kept: 'no',
    mustSurvive: true,
    secret: true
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
    path: 'flux-zone-purpose',
    where: 'browser-local',
    holds: 'Access Map zone purposes (moves to flux.zone_purpose on the router in U-TD9c)',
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
    path: 'flux-beacon-allow-http',
    where: 'browser-session',
    holds: 'Beacons allowed over plain HTTP in this tab',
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
