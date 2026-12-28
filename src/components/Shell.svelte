<script lang="ts">
  import { tr } from '../lib/i18n';
  import { POLL_MS, TIMEOUT_MS } from '../lib/defaults';
  import Topbar from './Topbar.svelte';
  import Sidebar from './Sidebar.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import Placeholder from '../screens/Placeholder.svelte';
  import NetworkMap from '../screens/NetworkMap.svelte';
  import Hub from '../screens/Hub.svelte';
  import Toasts from './Toasts.svelte';
  import ConfirmApply from './ConfirmApply.svelte';
  import UnsavedModal from './UnsavedModal.svelte';
  import BackToTop from './BackToTop.svelte';
  import ChangesBar from './ChangesBar.svelte';
  import { signInRequest } from '../lib/apSignIn';
  import ReloginModal from './ReloginModal.svelte';
  import AskHost from './AskHost.svelte';
  import RebootWait from './RebootWait.svelte';
  import DeviceDrawer from './DeviceDrawer.svelte';
  import PluginHost from './PluginHost.svelte';
  import LazyScreen from './LazyScreen.svelte';
  import { registerScreens, type ScreenLoader } from '../lib/screenCache';
  import { setHistoryPage } from '../lib/changeHistory';
  import Icon from './Icon.svelte';
  import { onMount, onDestroy, untrack } from 'svelte';
  import { route, routeTab, routerReachable, httpWarnDismissed, inspectedDeviceMac, go } from '../lib/stores';
  import { hasUnsavedChanges } from '../lib/unsaved';
  import { titles, HUBS, pageVisual } from '../lib/nav';
  import { plugins, loadPlugins } from '../lib/plugins';
  import { probeCapabilities } from '../lib/capabilities';
  import { startAutoUpdateLoop } from '../lib/update';
  import { runFleetConfigAudit } from '../lib/audit';
  import { confirmState, startRollbackConfirm } from '../lib/confirm';
  import { ensureRouterClockSynced } from '../lib/timeSync';
  import { call } from '../lib/ubus';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { attachSegGliders, attachPageHeadIcons } from '../lib/uiMotion';
  import { autoLabelFormRows } from '../lib/a11y';
  import { isPlainHttp } from '../lib/plainHttp';
  import { refreshMeshMembership } from '../lib/meshMembership';
  // Static: apMode is already in this chunk via pluginApi, so a lazy import() split nothing (U-BUILD-apmode-import).
  import { finalizeApServices, finalizeRouterServices, gwSvcFromQuery } from '../lib/apMode';
  import Notice from './Notice.svelte';

  let sidebarOpen = $state(false);
  let mainEl = $state<HTMLElement>();
  let reachTimer: ReturnType<typeof setInterval> | undefined;

  const plainHttp = isPlainHttp();

  let detachGliders: (() => void) | undefined;
  let detachPageIcons: (() => void) | undefined;
  let stopAutoUpdate: (() => void) | undefined;
  let deferredStart: (() => void) | undefined;
  /** Run `fn` ~2.5 s after mount, once the browser is idle; returns a cancel function. */
  function whenSettled(fn: () => void): () => void {
    let idleId: number | undefined;
    const t = setTimeout(() => {
      const ric = (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => number) | undefined;
      if (ric) idleId = ric(fn, { timeout: 3000 });
      else fn();
    }, 2500);
    return () => {
      clearTimeout(t);
      const cic = (globalThis as { cancelIdleCallback?: unknown }).cancelIdleCallback as ((id: number) => void) | undefined;
      if (idleId !== undefined && cic) cic(idleId);
    };
  }
  function resolvePageVisual(pageId: string): { icon: string; tone: string } {
    const plug = $plugins.find((p) => p.id === pageId);
    if (plug) {
      return { icon: plug.icon?.startsWith('i-') ? plug.icon : 'i-plugin', tone: 'violet' };
    }
    return pageVisual(pageId);
  }
  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (hasUnsavedChanges()) {
      e.preventDefault();
      e.returnValue = '';
    }
  }

  onMount(() => {
    if (mainEl) {
      detachGliders = attachSegGliders(mainEl);
      detachPageIcons = attachPageHeadIcons(mainEl, resolvePageVisual);
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    loadPlugins();
    probeCapabilities();
    void refreshMeshMembership(true);
    // Background work (12 h update check, clock check, fleet config audit) waits until the first
    // screen has loaded and the browser is idle, so it does not compete with the page's own
    // requests on the router's single rpcd.
    deferredStart = whenSettled(() => {
      stopAutoUpdate = startAutoUpdateLoop();
      // Detect only: never change the router clock without an explicit user action.
      void ensureRouterClockSynced({ readOnly: Boolean($session.readOnly), detectOnly: true }).then((res) => {
        if (res.status === 'needs_sync' || res.status === 'clock_suspect') toast(res.message, 'warning');
      });
      void runFleetConfigAudit().catch(() => {});
    });
    if (typeof location !== 'undefined') {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read once at start, never shown
      const sp = new URLSearchParams(location.search);
      if (sp.get('confirm') === '1') {
        const disableApSvc = sp.get('ap_svc') === 'off';
        // HW-54: back to Gateway mode at a new address: enable these at boot only on Keep.
        const enableGwSvc = gwSvcFromQuery(sp.get('gw_svc'));
        sp.delete('confirm');
        sp.delete('ap_svc');
        sp.delete('gw_svc');
        const nextSearch = sp.toString();
        history.replaceState(null, '', `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash}`);
        startRollbackConfirm('Recent LAN / AP changes', {
          timeout: 90,
          ...(disableApSvc
            ? {
                onKeep: () => {
                  void finalizeApServices(true);
                }
              }
            : enableGwSvc.length
              ? {
                  onKeep: () => {
                    void finalizeRouterServices(enableGwSvc).then((w) => w.forEach((m) => toast(m, 'error')));
                  }
                }
              : {})
        });
      }
    }
    reachTimer = setInterval(async () => {
      if ($routerReachable) return;
      try {
        await call('session', 'access', {}, { timeoutMs: TIMEOUT_MS.sessionProbe, retries: 0 });
        routerReachable.set(true);
      } catch { /* still unreachable */ }
    }, POLL_MS.reachability);
  });
  onDestroy(() => {
    clearInterval(reachTimer);
    detachGliders?.();
    detachPageIcons?.();
    deferredStart?.();
    stopAutoUpdate?.();
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload);
  });

  // Lazy-loaded screens keep the initial JS chunk small while supporting all
  // consolidated hubs AND legacy direct #hash routes.
  const loaders: Record<string, ScreenLoader> = {
    devices: () => import('../screens/Devices.svelte'),
    traffic: () => import('../screens/TrafficMonitor.svelte'),
    speedlog: () => import('../screens/SpeedUptime.svelte'),
    usage: () => import('../screens/UsageHistory.svelte'),
    log: () => import('../screens/SystemLog.svelte'),
    wireless: () => import('../screens/Wireless.svelte'),
    wifischedule: () => import('../screens/WifiSchedule.svelte'),
    guest: () => import('../screens/GuestNetwork.svelte'),
    iot: () => import('../screens/IotNetwork.svelte'),
    channels: () => import('../screens/ChannelScanner.svelte'),
    firewall: () => import('../screens/Firewall.svelte'),
    accessmap: () => import('../screens/AccessMap.svelte'),
    dmz: () => import('../screens/Dmz.svelte'),
    portfwd: () => import('../screens/PortForwarding.svelte'),
    parental: () => import('../screens/ParentalControls.svelte'),
    extend: () => import('../screens/ExtendWifi.svelte'),
    apmode: () => import('../screens/AccessPoint.svelte'),
    mesh: () => import('../screens/Mesh.svelte'),
    beacons: () => import('../screens/Beacons.svelte'),
    aiprotect: () => import('../screens/NetworkProtection.svelte'),
    vpn: () => import('../screens/Vpn.svelte'),
    tailscale: () => import('../screens/Tailscale.svelte'),
    wan: () => import('../screens/Wan.svelte'),
    ddns: () => import('../screens/Ddns.svelte'),
    qos: () => import('../screens/Qos.svelte'),
    steering: () => import('../screens/Steering.svelte'),
    dualwan: () => import('../screens/DualWan.svelte'),
    upnp: () => import('../screens/Upnp.svelte'),
    usb: () => import('../screens/UsbApps.svelte'),
    services: () => import('../screens/Services.svelte'),
    firmware: () => import('../screens/Firmware.svelte'),
    lan: () => import('../screens/Lan.svelte'),
    segments: () => import('../screens/Segments.svelte'),
    ipv6: () => import('../screens/Ipv6.svelte'),
    admin: () => import('../screens/Administration.svelte'),
    alerts: () => import('../screens/Alerts.svelte'),
    history: () => import('../screens/ChangeHistory.svelte'),
    leds: () => import('../screens/Leds.svelte'),
    software: () => import('../screens/Software.svelte'),
    doctor: () => import('../screens/Doctor.svelte'),
    health: () => import('../screens/ConfigHealth.svelte'),
    diag: () => import('../screens/Diagnostics.svelte'),
    wizard: () => import('../screens/SetupWizard.svelte')
  };

  function closeDrawerOn(_route: unknown, _tab: unknown) {
    sidebarOpen = false;
    inspectedDeviceMac.set(null);
  }

  registerScreens(loaders);

  // Pick up a join/leave/mode change made on another page (throttled inside).
  $effect.pre(() => {
    if ($route) untrack(() => void refreshMeshMembership());
  });
  // Close the phone nav drawer and Device Inspector sidebar whenever the route or hub tab changes (back button, card links, palette).
  $effect.pre(() => {
    const [r, tab] = [$route, $routeTab];
    untrack(() => closeDrawerOn(r, tab));
  });
  let isHub = $derived($route in HUBS);
  let activePageId = $derived(isHub
    ? (HUBS[$route]?.tabs.some((t) => t.id === $routeTab) ? $routeTab : (HUBS[$route]?.tabs[0]?.id ?? $route))
    : $route);
  $effect.pre(() => {
    const page = activePageId;
    untrack(() => setHistoryPage(page));
  });
  let screenLoader = $derived(loaders[$route]);
  let activePlugin = $derived($plugins.find((p) => p.id === $route) || null);

  // The access point sign-in window: loaded when first needed, because most visits never open it.
  let SignInWindow = $state<typeof import('./ApSignInWindow.svelte').default>();
  $effect(() => {
    if (!$signInRequest || SignInWindow) return;
    import('./ApSignInWindow.svelte').then(
      (m) => (SignInWindow = m.default),
      () => {
        toast(tr('apSignIn.loadFailed', 'Could not open the sign-in window. Reload the page.'), 'error');
        $signInRequest?.finish('cancel');
      }
    );
  });
</script>

<!-- While a change awaits Keep/Revert the page behind the dialog is inert: no clicks, no keyboard
     focus, so nothing can trigger another save that would cancel the router's safety rollback. -->
<div class="app" inert={$confirmState.active}>
  <div class="brandbar">
    <div class="logo"><svg width="22" height="22" aria-hidden="true"><use href="#i-flux" /></svg></div>
    <div class="brand-txt"><b>{tr('shell.flux', 'Flux')}</b><span>{tr('shell.openwrtUi', 'OpenWrt\u00a0UI')}</span></div>
  </div>

  <Topbar onMenu={() => (sidebarOpen = !sidebarOpen)} />
  <Sidebar open={sidebarOpen} onNavigate={() => (sidebarOpen = false)} />

  <main bind:this={mainEl} class="main" tabindex="-1" data-page-id={activePageId} use:autoLabelFormRows>
    {#if !$routerReachable}
      <Notice tone="crit" role="alert"><b>{tr('shell.routerUnreachable', 'Router unreachable.')}</b> {tr('shell.retryingConnectionAutomatically', 'Retrying connection automatically…')}</Notice>
    {/if}

    {#if plainHttp && !$httpWarnDismissed}
      <Notice role="status">
        {tr('shell.connectedOverUnencryptedHttp', 'Connected over unencrypted HTTP.')}
        <button class="link-btn" type="button" onclick={() => go('admin')}>{tr('shell.enableHttpsInAdministration', 'Enable HTTPS in Administration ›')}</button>
        {#snippet action()}
          <button class="toast-x" type="button" onclick={() => httpWarnDismissed.set(true)} aria-label={tr('shell.dismissHttpWarning', 'Dismiss HTTP warning')}>
            <Icon name="i-x" size={14} />
          </button>
        {/snippet}
      </Notice>
    {/if}

    {#key $route}
      <div class="page-enter">
        {#if $route === 'map'}
          <NetworkMap />
        {:else if isHub}
          <Hub hubId={$route} {loaders} />
        {:else if screenLoader}
          <LazyScreen id={$route} loader={screenLoader} />
        {:else if activePlugin}
          <PluginHost plugin={activePlugin} />
        {:else}
          <Placeholder id={$route} title={titles[$route] ?? tr('shell.flux', 'Flux')} />
        {/if}
      </div>
    {/key}
  </main>
</div>

<CommandPalette />
<ChangesBar />
<DeviceDrawer />
<BackToTop target={mainEl} />
<Toasts />
<ConfirmApply />
<UnsavedModal />
<AskHost />
{#if SignInWindow}<SignInWindow />{/if}
<ReloginModal />
<RebootWait />
