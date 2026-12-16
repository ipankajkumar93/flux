<script lang="ts">
  import { POLL_MS } from '../lib/defaults';
  import { onMount, onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import NotificationsPanel from './topbar/NotificationsPanel.svelte';
  import { theme, toggleTheme, paletteOpen, session, rebootingState, go, pendingHealthTargetIp } from '../lib/stores';
  import { fleetAuditState, runFleetConfigAudit } from '../lib/audit';
  import { meshSyncState } from '../lib/meshSync';
  import { pendingUpdateSummary, refreshFleetUpdateChecks } from '../lib/update';
  import { guardNavigation } from '../lib/unsaved';
  import { logout } from '../lib/ubus';
  import { getBoard, getWan } from '../lib/net';
  import { shortFirmware } from '../lib/firmwareLabel';
  import { alertRoutersOf, badgeText, wanPillText, wanPillTitle } from '../lib/topbarView';

  interface Props {
    onMenu?: () => void;
  }
  let { onMenu = () => {} }: Props = $props();

  const version = __APP_VERSION__;
  let model = $state('');
  let firmware = $state('');
  // Collapsed to the version by default; a click shows the full build string for 15 s.
  const FIRMWARE_EXPAND_MS = 15_000;
  let firmwareExpanded = $state(false);
  let firmwareTimer: ReturnType<typeof setTimeout> | null = null;
  const firmwareShort = $derived(shortFirmware(firmware));
  function toggleFirmware() {
    if (firmwareTimer) clearTimeout(firmwareTimer);
    firmwareExpanded = !firmwareExpanded;
    firmwareTimer = firmwareExpanded
      ? setTimeout(() => {
          firmwareExpanded = false;
          firmwareTimer = null;
        }, FIRMWARE_EXPAND_MS)
      : null;
  }
  let wanUp = $state<boolean | null>(null);
  let timer: ReturnType<typeof setInterval> | undefined;
  let notifOpen = $state(false);
  let notifWrapEl = $state<HTMLElement>();

  const report = $derived($fleetAuditState.report);
  const alertRouters = $derived(alertRoutersOf(report, $meshSyncState));
  const totalAlerts = $derived(alertRouters.reduce((sum, r) => sum + r.count, 0));
  const pendingUpdates = $derived($pendingUpdateSummary.pendingRouters);
  const totalNotifications = $derived(totalAlerts + $pendingUpdateSummary.totalCount);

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
      .then((b) => {
        model = b.model;
        firmware = b.firmware;
      })
      .catch(() => {
        /* leave blank until ubus is reachable */
      });
    void refreshWan();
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

  function openSoftwareUpdates() {
    notifOpen = false;
    go('hub-system', 'software');
  }

  function doLogout() {
    guardNavigation(() => {
      void logout();
    });
  }
  // Spaces kept on both sides: Svelte trims plain text at an {#if} block edge.
  const FW_SEP = ' · ';
</script>

<header class="topbar">
  <button class="hamburger" onclick={onMenu} aria-label="Open menu"><Icon name="i-menu" size={20} /></button>
  <div class="model">
    {model || 'Router'}
    <!-- prettier-ignore -->
    <small>
      {#if firmware}
        {#if firmwareShort !== firmware}
          <button type="button" class="fw-toggle" aria-expanded={firmwareExpanded} title={firmwareExpanded ? 'Show the short version' : 'Show the full firmware build'} onclick={toggleFirmware}>{firmwareExpanded ? firmware : firmwareShort}</button>
        {:else}{firmware}{/if}{FW_SEP}
      {/if}Flux {version}</small>
  </div>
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
      onclick={toggleNotifs}
      style="position:relative"
    >
      <Icon name="i-bell" />
      {#if totalNotifications > 0}
        <span class="notif-badge" aria-hidden="true">{badgeText(totalNotifications)}</span>
      {/if}
    </button>
    {#if notifOpen}
      <NotificationsPanel
        {pendingUpdates}
        {alertRouters}
        hasReport={Boolean(report)}
        onOpenHealth={openConfigHealth}
        onOpenSoftware={openSoftwareUpdates}
      />
    {/if}
  </div>
  <button class="tbtn" id="cmdBtn" onclick={() => paletteOpen.set(true)} aria-label="Search">
    <Icon name="i-search" /><span class="lbltxt">Search</span><kbd class="kbd">⌘K</kbd>
  </button>
  <span class="pill" class:up={wanUp === true} class:down={wanUp === false} title={wanPillTitle(wanUp)}>
    <span class="dot" class:down={wanUp === false} class:pending={wanUp === null} aria-hidden="true"></span>
    {wanPillText(wanUp)}
  </span>
  <button class="tbtn icbtn" onclick={toggleTheme} aria-label="Toggle theme">
    <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} />
  </button>
  <button
    class="tbtn tb-logout"
    onclick={doLogout}
    aria-label="Logout"
    title={$session.username ? `Signed in as ${$session.username} · Logout` : 'Logout'}
  >
    <Icon name="i-logout" /> <span class="tb-label">Logout</span>
  </button>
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
  .fw-toggle {
    all: unset;
    cursor: pointer;
    border-bottom: 1px dotted currentColor;
  }
  .fw-toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 3px;
  }
</style>
