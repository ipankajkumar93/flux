<script lang="ts">
  import { POLL_MS } from '../lib/defaults';
  import { onMount, onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { theme, toggleTheme, paletteOpen, session, rebootingState, go, pendingHealthTargetIp } from '../lib/stores';
  import { fleetAuditState, runFleetConfigAudit } from '../lib/audit';
  import { meshSyncState } from '../lib/meshSync';
  import { pendingUpdateSummary, refreshFleetUpdateChecks, type FleetRouterUpdateStatus } from '../lib/update';
  import { guardNavigation } from '../lib/unsaved';
  import { logout } from '../lib/ubus';
  import { getBoard, getWan } from '../lib/net';
  import { shortFirmware } from '../lib/firmwareLabel';

  export let onMenu: () => void = () => {};

  const version = __APP_VERSION__;
  let model = '';
  let firmware = '';
  // Collapsed to the version by default; a click shows the full build string for 15 s.
  const FIRMWARE_EXPAND_MS = 15_000;
  let firmwareExpanded = false;
  let firmwareTimer: ReturnType<typeof setTimeout> | null = null;
  $: firmwareShort = shortFirmware(firmware);
  function toggleFirmware() {
    if (firmwareTimer) clearTimeout(firmwareTimer);
    firmwareExpanded = !firmwareExpanded;
    firmwareTimer = firmwareExpanded ? setTimeout(() => { firmwareExpanded = false; firmwareTimer = null; }, FIRMWARE_EXPAND_MS) : null;
  }
  let wanUp: boolean | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let notifOpen = false;
  let notifWrapEl: HTMLElement | undefined;

  $: report = $fleetAuditState.report;
  $: outOfSyncIps = $meshSyncState.outOfSyncIps;
  $: alertRouters = (() => {
    const map = new Map<string, { ip: string; name: string; role: string; count: number; outOfSync: boolean; topTitle: string }>();
    for (const r of report?.routers ?? []) {
      const oos = r.outOfSync || outOfSyncIps.includes(r.ip);
      if (r.findings.length > 0 || oos) {
        map.set(r.ip, {
          ip: r.ip,
          name: r.name,
          role: r.role,
          count: r.findings.length || (oos ? 1 : 0),
          outOfSync: oos,
          topTitle: r.findings[0]?.title || 'Wi-Fi configuration out of sync'
        });
      }
    }
    for (const ip of outOfSyncIps) {
      if (!map.has(ip)) {
        map.set(ip, {
          ip,
          name: $meshSyncState.outOfSyncNames[ip] || ip,
          role: 'adopt',
          count: 1,
          outOfSync: true,
          topTitle: 'Adopted AP is out of sync'
        });
      }
    }
    return [...map.values()];
  })();
  $: totalAlerts = alertRouters.reduce((sum, r) => sum + r.count, 0);
  $: updateSummary = $pendingUpdateSummary;
  $: pendingUpdates = updateSummary.pendingRouters;
  $: totalNotifications = totalAlerts + updateSummary.totalCount;

  async function refreshWan() {
    if (typeof document !== 'undefined' && document.hidden) return;
    if ($rebootingState.active) return;
    try {
      wanUp = (await getWan()).up;
    } catch {
      /* keep last known value */
    }
  }

  function onDocClick(e: MouseEvent) {
    if (notifOpen && notifWrapEl && e.target instanceof Node && !notifWrapEl.contains(e.target)) {
      notifOpen = false;
    }
  }

  function onDocKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && notifOpen) notifOpen = false;
  }

  onMount(() => {
    getBoard()
      .then((b) => { model = b.model; firmware = b.firmware; })
      .catch(() => { /* leave blank until ubus is reachable */ });
    refreshWan();
    timer = setInterval(refreshWan, POLL_MS.wanStatus);
    if (typeof document !== 'undefined') {
      document.addEventListener('click', onDocClick);
      document.addEventListener('keydown', onDocKeydown);
    }
  });
  onDestroy(() => {
    if (firmwareTimer) clearTimeout(firmwareTimer);
    clearInterval(timer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
    }
  });

  function toggleNotifs() {
    notifOpen = !notifOpen;
    if (notifOpen && !report && !$fleetAuditState.loading) {
      void runFleetConfigAudit().catch(() => {});
    }
    if (notifOpen && !$session.readOnly) {
      void refreshFleetUpdateChecks({ forceRefresh: false }).catch(() => {});
    }
  }

  function openConfigHealth(targetIp?: string) {
    notifOpen = false;
    if (targetIp) pendingHealthTargetIp.set(targetIp);
    go('hub-diag', 'health');
  }

  function openSoftwareUpdates(_target?: FleetRouterUpdateStatus) {
    notifOpen = false;
    go('hub-system', 'software');
  }

  function doLogout() {
    guardNavigation(() => { void logout(); });
  }
</script>

<header class="topbar">
  <button class="hamburger" on:click={onMenu} aria-label="Open menu"><Icon name="i-menu" size={20} /></button>
  <div class="model">{model || 'Router'} <small>
    {#if firmware}
      {#if firmwareShort !== firmware}
        <button type="button" class="fw-toggle" aria-expanded={firmwareExpanded} title={firmwareExpanded ? 'Show the short version' : 'Show the full firmware build'} on:click={toggleFirmware}>{firmwareExpanded ? firmware : firmwareShort}</button>
      {:else}{firmware}{/if}{' · '}
    {/if}Flux {version}</small></div>
  <div class="top-spacer"></div>
  {#if $session.readOnly}
    <span class="statechip st-sched" title="Signed in with a read-only account">Read-only</span>
  {/if}
  <div class="notif-wrap" bind:this={notifWrapEl} style="position:relative">
    <button
      class="tbtn icbtn notif-btn"
      type="button"
      aria-label={totalNotifications > 0 ? `Notifications (${totalNotifications})` : 'Notifications'}
      aria-expanded={notifOpen}
      title="Config Health &amp; Fleet Updates"
      on:click={toggleNotifs}
      style="position:relative"
    >
      <Icon name="i-bell" />
      {#if totalNotifications > 0}
        <span class="notif-badge" aria-hidden="true">{totalNotifications > 99 ? '99+' : totalNotifications}</span>
      {/if}
    </button>
    {#if notifOpen}
      <div class="notif-pop panel" role="dialog" aria-label="Notifications">
        <div class="panel-h" style="padding:10px 14px;flex:0 0 auto">
          <h2 style="font-size:13.5px;margin:0">Notifications</h2>
          <button
            class="btn sm ghost"
            type="button"
            style="min-width:auto;height:24px;padding:0 8px;margin-left:auto"
            on:click={() => {
              void runFleetConfigAudit().catch(() => {});
              if (!$session.readOnly) void refreshFleetUpdateChecks({ forceRefresh: true }).catch(() => {});
            }}
          >
            {$fleetAuditState.loading ? 'Scanning…' : 'Scan'}
          </button>
        </div>
        <div class="notif-scroll">
          {#if pendingUpdates.length > 0}
            <div class="notif-sec-lbl">Fleet Updates ({pendingUpdates.length})</div>
            {#each pendingUpdates as pu (pu.ip)}
              <button
                type="button"
                class="notif-row"
                on:click={() => openSoftwareUpdates(pu)}
              >
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                  <b>{pu.name}</b>
                  <span class="statechip st-sched">
                    Flux {pu.availableVersion.replace(/-r?\d+$/, '')}
                  </span>
                </div>
                <div class="hint" style="font-size:12px;text-align:left">
                  {pu.role === 'gateway' ? 'Gateway' : pu.role === 'adopt' ? 'Adopted AP' : 'Monitored AP'} · {pu.installedVersion ? `${pu.installedVersion} → ${pu.availableVersion}` : 'Update available'}
                </div>
              </button>
            {/each}
          {/if}
          {#if $fleetAuditState.loading && !report && !pendingUpdates.length}
            <span class="hint">Scanning Gateway &amp; Beacons…</span>
          {:else if alertRouters.length > 0}
            {#if pendingUpdates.length > 0}
              <div class="notif-sec-lbl">Config Health Alerts</div>
            {/if}
            {#each alertRouters as ar (ar.ip)}
              <button
                type="button"
                class="notif-row"
                on:click={() => openConfigHealth(ar.ip)}
              >
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                  <b>{ar.name}</b>
                  <span class="statechip {ar.outOfSync ? 'st-paused' : 'st-sched'}">
                    {ar.outOfSync ? 'Out of sync' : `${ar.count} issue${ar.count === 1 ? '' : 's'}`}
                  </span>
                </div>
                <div class="hint" style="font-size:12px;text-align:left">{ar.topTitle}</div>
              </button>
            {/each}
          {:else if !pendingUpdates.length}
            <div style="font-size:13px;color:var(--good)">No security risks, config drift, or pending updates.</div>
          {/if}
        </div>
        <div class="notif-foot">
          {#if alertRouters.length > 0 && pendingUpdates.length > 0}
            <div style="display:flex;gap:8px">
              <button class="btn sm primary" type="button" style="flex:1;justify-content:center" on:click={() => openConfigHealth()}>
                Config Health ›
              </button>
              <button class="btn sm" type="button" style="flex:1;justify-content:center" on:click={() => openSoftwareUpdates()}>
                Software ›
              </button>
            </div>
          {:else if pendingUpdates.length > 0}
            <button class="btn sm primary" type="button" style="width:100%;justify-content:center" on:click={() => openSoftwareUpdates()}>
              Open Software Updates ›
            </button>
          {:else}
            <button class="btn sm primary" type="button" style="width:100%;justify-content:center" on:click={() => openConfigHealth()}>
              Open Config Health ›
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
  <button class="tbtn" id="cmdBtn" on:click={() => paletteOpen.set(true)} aria-label="Search">
    <Icon name="i-search" /><span class="lbltxt">Search</span><kbd class="kbd">⌘K</kbd>
  </button>
  <span
    class="pill"
    class:up={wanUp === true}
    class:down={wanUp === false}
    title={(wanUp === null ? 'Checking Internet status…' : wanUp ? 'Internet is online' : 'Internet is offline') + ' · auto-refreshes every 5s'}
  >
    <span class="dot" class:down={wanUp === false} class:pending={wanUp === null} aria-hidden="true"></span>
    {wanUp === null ? 'Checking…' : wanUp ? 'Online' : 'Offline'}
  </span>
  <button class="tbtn icbtn" on:click={toggleTheme} aria-label="Toggle theme">
    <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} />
  </button>
  <button class="tbtn tb-logout" on:click={doLogout} aria-label="Logout" title={$session.username ? `Signed in as ${$session.username} · Logout` : 'Logout'}><Icon name="i-logout" /> <span class="tb-label">Logout</span></button>
</header>

<style>
  .notif-badge {
    position: absolute;
    top: -4px;
    right: -4px;
    min-width: 17px;
    height: 17px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--crit);
    color: var(--on-crit);
    font-size: 10px;
    font-weight: 700;
    line-height: 17px;
    text-align: center;
    pointer-events: none;
  }
  .notif-pop {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: min(360px, calc(100vw - 24px));
    max-height: min(440px, 74vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    z-index: 60;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
  }
  /* Phones: the bell is not at the screen edge (WAN pill, theme, logout follow it), so a panel
     anchored to it ran off the left side. Pin it as a full-width sheet under the top bar. */
  @media (max-width: 640px) {
    .notif-pop {
      position: fixed;
      top: calc(env(safe-area-inset-top, 0px) + 64px);
      left: 10px;
      right: 10px;
      width: auto;
      max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 84px);
    }
  }
  .notif-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 10px 14px;
    display: grid;
    gap: 8px;
    align-content: start;
  }
  .notif-foot {
    flex: 0 0 auto;
    padding: 10px 14px;
    border-top: 1px solid var(--line-soft);
    background: var(--panel);
  }
  .notif-row {
    width: 100%;
    text-align: left;
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 8px 10px;
    cursor: pointer;
    color: inherit;
    display: grid;
    gap: 3px;
  }
  .notif-row:hover {
    border-color: var(--accent);
  }
  .notif-sec-lbl {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-dim);
    margin-top: 2px;
  }
  .fw-toggle {
    all: unset;
    cursor: pointer;
    border-bottom: 1px dotted currentColor;
  }
  .fw-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
</style>
