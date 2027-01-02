<script lang="ts">
  import { tr } from '../lib/i18n';
  import { POLL_MS } from '../lib/defaults';
  import { onMount, onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import NotificationsPanel from './topbar/NotificationsPanel.svelte';
  import { openPasswordCard } from '../lib/jump';
  import { theme, toggleTheme, paletteOpen, session, rebootingState, go, pendingHealthTargetIp, route, routeTab, subPath } from '../lib/stores';
  import { fleetAuditState, startFleetAudit } from '../lib/auditStore';
  import { meshSyncState } from '../lib/meshSync';
  import { pendingUpdateSummary, refreshFleetUpdateChecks } from '../lib/update';
  import { guardNavigation } from '../lib/unsaved';
  import { logout } from '../lib/ubus';
  import { privacyHidden } from '../lib/privacy';
  import { meshMembership, meshRoleLabel } from '../lib/meshMembership';
  import { getBoard, getWan } from '../lib/net';
  import { shortFirmware } from '../lib/firmwareLabel';
  import { apsWithoutPassword, refreshRootPassword, rootPasswordMissing } from '../lib/rootPassword';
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
  const role = $derived(meshRoleLabel($meshMembership));
  let wanUp = $state<boolean | null>(null);
  let timer: ReturnType<typeof setInterval> | undefined;
  let passwordTimer: ReturnType<typeof setInterval> | undefined;
  let notifOpen = $state(false);
  let notifWrapEl = $state<HTMLElement>();

  // Close the notifications popover whenever the route or hub tab changes (e.g. browser Back/Forward).
  $effect(() => {
    void $route;
    void $routeTab;
    void $subPath;
    notifOpen = false;
  });

  const report = $derived($fleetAuditState.report);
  const alertRouters = $derived(alertRoutersOf(report, $meshSyncState));
  const totalAlerts = $derived(alertRouters.reduce((sum, r) => sum + r.count, 0));
  const pendingUpdates = $derived($pendingUpdateSummary.pendingRouters);
  // Routers without a root password ('' = this one): stays until a password is set, whatever was closed or scanned.
  const noPassword = $derived([
    ...($rootPasswordMissing
      ? [{ ip: '', name: report?.routers.find((r) => r.ip === report.localIp)?.name || tr('autoChannel.thisRouter', 'This router') }]
      : []),
    ...Object.entries($apsWithoutPassword).map(([ip, name]) => ({ ip, name }))
  ]);
  const totalNotifications = $derived(noPassword.length + totalAlerts + $pendingUpdateSummary.totalCount);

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

  /** A password set in LuCI or over SSH ends the warnings too; idle polls check only this router (HW-192). */
  function recheckPassword() {
    if (!document.hidden && !$rebootingState.active && $rootPasswordMissing) void refreshRootPassword(false);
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
    passwordTimer = setInterval(recheckPassword, POLL_MS.rootPassword);
    if (typeof document !== 'undefined') {
      document.addEventListener('click', onDocClick);
      document.addEventListener('keydown', onDocKeydown);
      document.addEventListener('visibilitychange', recheckPassword);
    }
  });
  onDestroy(() => {
    if (firmwareTimer) clearTimeout(firmwareTimer);
    clearInterval(timer);
    clearInterval(passwordTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
      document.removeEventListener('visibilitychange', recheckPassword);
    }
  });

  function toggleNotifs() {
    notifOpen = !notifOpen;
    if (notifOpen) void refreshRootPassword();
    if (notifOpen && !report && !$fleetAuditState.loading) {
      void startFleetAudit();
    }
    if (notifOpen && !$session.readOnly) {
      void refreshFleetUpdateChecks({ forceRefresh: false }).catch(() => {});
    }
  }

  function openConfigHealth(targetIp?: string) {
    notifOpen = false;
    if (targetIp) pendingHealthTargetIp.set(targetIp);
    go('diagnostics-logs', 'config-health');
  }

  function openPassword(ip: string) {
    notifOpen = false;
    void openPasswordCard(ip);
  }

  function openSoftwareUpdates() {
    notifOpen = false;
    go('system-admin', 'software');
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
  <button class="hamburger" onclick={onMenu} aria-label={tr('topbar.openMenu', 'Open menu')}><Icon name="i-menu" size={20} /></button>
  <div class="model">
    <span class="model-line">
      <span class="model-name">{model || tr('common.router', 'Router')}</span>
      {#if role}<span class="statechip role-chip {role.cls}" title={role.title}>{role.text}</span>{/if}
    </span>
    <!-- prettier-ignore -->
    <small>
      {#if firmware}
        {#if firmwareShort !== firmware}
          <button type="button" class="fw-toggle" aria-expanded={firmwareExpanded} title={firmwareExpanded ? tr('topbar.showTheShortVersion', 'Show the short version') : tr('topbar.showTheFullFirmwareBuild', 'Show the full firmware build')} onclick={toggleFirmware}>{firmwareExpanded ? firmware : firmwareShort}</button>
        {:else}{firmware}{/if}{FW_SEP}
      {/if}{tr('topbar.flux', 'Flux {version}', { version })}</small>
  </div>
  <div class="top-spacer"></div>
  {#if $session.readOnly}
    <span class="statechip st-sched" title={tr('topbar.signedInWithARead', 'Signed in with a read-only account')}>{tr('topbar.readOnly', 'Read-only')}</span>
  {/if}
  <button
    class="tbtn icbtn eye"
    class:closed={$privacyHidden}
    type="button"
    onclick={() => privacyHidden.update((h) => !h)}
    aria-label={tr('topbar.hidePrivate', 'Hide private details')}
    aria-pressed={$privacyHidden}
    title={$privacyHidden
      ? tr('topbar.privateHidden', 'Private details are hidden. Click to show them.')
      : tr('topbar.privateShown', 'Hide private details such as names, addresses, uptime and device counts')}
  >
    <Icon name={$privacyHidden ? 'i-eye-off' : 'i-eye'} />
  </button>
  <div class="notif-wrap u-position-relative" bind:this={notifWrapEl}>
    <button
      class="tbtn icbtn notif-btn u-position-relative"
      type="button"
      aria-label={totalNotifications > 0 ? `Notifications (${totalNotifications})` : tr('topbar.notifications', 'Notifications')}
      aria-expanded={notifOpen}
      title={tr('topbar.configHealthFleetUpdates', 'Config Health & Fleet Updates')}
      onclick={toggleNotifs}
    >
      <Icon name="i-bell" />
      {#if totalNotifications > 0}
        <span class="notif-badge" aria-hidden="true">{badgeText(totalNotifications)}</span>
      {/if}
    </button>
    {#if notifOpen}
      <NotificationsPanel
        {noPassword}
        onOpenPassword={openPassword}
        {pendingUpdates}
        {alertRouters}
        hasReport={Boolean(report)}
        onOpenHealth={openConfigHealth}
        onOpenSoftware={openSoftwareUpdates}
      />
    {/if}
  </div>
  <button class="tbtn" id="cmdBtn" onclick={() => paletteOpen.set(true)} aria-label={tr('topbar.search', 'Search')}>
    <Icon name="i-search" /><span class="lbltxt">{tr('topbar.search', 'Search')}</span><kbd class="kbd">⌘K</kbd>
  </button>
  <span class="pill" class:up={wanUp === true} class:down={wanUp === false} title={wanPillTitle(wanUp)}>
    <span class="dot" class:down={wanUp === false} class:pending={wanUp === null} aria-hidden="true"></span>
    {wanPillText(wanUp)}
  </span>
  <button class="tbtn icbtn" onclick={toggleTheme} aria-label={tr('topbar.toggleTheme', 'Toggle theme')}>
    <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} />
  </button>
  <button
    class="tbtn tb-logout"
    onclick={doLogout}
    aria-label={tr('topbar.logout', 'Logout')}
    title={$session.username ? `Signed in as ${$session.username} · Logout` : tr('topbar.logout', 'Logout')}
  >
    <Icon name="i-logout" /> <span class="tb-label">{tr('topbar.logout', 'Logout')}</span>
  </button>
</header>

<style>
  /* Green: everything is readable. Red: private details are hidden. The icon changes too. */
  .eye {
    background: var(--good-soft);
    border-color: color-mix(in srgb, var(--good) 45%, transparent);
    color: var(--good-text);
  }
  .eye.closed {
    background: var(--crit-soft);
    border-color: color-mix(in srgb, var(--crit) 45%, transparent);
    color: var(--crit-text);
  }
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
    /* `all: unset` drops position; the touch hit area (app.css ::after) must stay on this button,
       not stretch over the whole topbar (U-X3a). */
    position: relative;
    cursor: pointer;
    border-bottom: 1px dotted currentColor;
  }
  .fw-toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 3px;
  }
</style>
