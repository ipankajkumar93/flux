<script lang="ts">
  import Facts from '../components/Facts.svelte';
  import { tr } from '../lib/i18n';
  import { POLL_MS, PROBE_HOST } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import WanLiveStatus from '../components/wan/WanLiveStatus.svelte';
  import WanForm from '../components/wan/WanForm.svelte';
  import {
    findActiveWanConflict,
    loadWan,
    loadWanDeviceChoices,
    wanProblem,
    wanOverlap,
    reconnectWan,
    testWanPing,
    getWanLive,
    type WanCfg
  } from '../lib/wan';
  import { cachedPublicIp, getDevices, getLog, getPublicIp, isPrivateIp, type WanStatus } from '../lib/net';
  import { getExternalConflictWarning } from '../lib/uciTx';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { mtuWarning, pingText, pppoeFailureReason, wanDiff, wanLuciRows, type DiffRow } from '../lib/wanView';
  import { applyWanRun } from '../lib/wanRun';
  import Notice from '../components/Notice.svelte';

  let cfg = $state<WanCfg | null>(null);
  let live = $state<WanStatus | null>(null);
  let publicIp = $state<string | null>(null);
  let publicIpBusy = $state(false);
  async function lookupPublicIp() {
    publicIpBusy = true;
    try {
      publicIp = await getPublicIp();
    } finally {
      publicIpBusy = false;
    }
  }
  let wanClash = $state('');
  let wanDevices = $state<string[]>([]);
  let pppoeError = $state('');
  let orig = $state('');
  let reviewOpen = $state(false);
  let reviewRows = $state<DiffRow[]>([]);
  let reviewWarning = $state('');

  // The checks live in the lib (wanProblem), which saveWan runs again: they cannot be bypassed here (C-15).
  const problem = wanProblem;

  async function openReview() {
    if (!cfg) return;
    const bad = problem(cfg) || (await wanOverlap($state.snapshot(cfg)).catch(() => '')); // a failed read stops the save itself
    if (bad) {
      toast(bad, 'error');
      return;
    }
    reviewRows = orig ? wanDiff(JSON.parse(orig), $state.snapshot(cfg)) : [];
    // LuCI or another session may have staged edits in network: applying here would commit them too (C-19).
    reviewWarning = (await getExternalConflictWarning(['network'])) ?? '';
    reviewOpen = true;
  }
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let testing = $state(false);
  let pingResult = $state('');
  let pingOk = $state<boolean | null>(null);

  async function load() {
    loading = true;
    try {
      const [c, lv, devs, clash] = await Promise.all([
        loadWan(),
        getWanLive().catch(() => null),
        getDevices().catch(() => []),
        findActiveWanConflict().catch(() => '')
      ]);
      const devices = await loadWanDeviceChoices(
        devs.map((d) => d.name).filter((n) => n && n !== 'lo'),
        c.device
      );
      const nextPppoeError =
        c.proto === 'pppoe' && lv && !lv.up
          ? pppoeFailureReason(await getLog(80).catch(() => []))
          : '';
      live = lv;
      pppoeError = nextPppoeError;
      if (lv?.up && isPrivateIp(lv.ipv4)) {
        // Only reuse an explicit lookup; never contact a third-party service automatically.
        publicIp = cachedPublicIp() ?? publicIp;
      } else {
        publicIp = null;
      }
      wanClash = clash;
      wanDevices = devices;
      // HW-115: assign cfg and orig together after all awaits so dirty is never true on initial load.
      cfg = c;
      orig = JSON.stringify(c);
      error = '';
    } catch {
      error = tr('wan.couldNotReadTheInternet', 'Could not read the internet configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });
  // Keep live connection status current while the page is open without touching unsaved form edits (HW-182).
  $effect(() => {
    if (loading || error || !cfg) return;
    let inFlight = false;
    const timer = setInterval(() => {
      if (document.hidden || busy || inFlight) return;
      inFlight = true;
      void getWanLive()
        .then(async (lv) => {
          const prevUp = live?.up;
          live = lv;
          if (lv.up && isPrivateIp(lv.ipv4)) {
            publicIp = cachedPublicIp() ?? publicIp;
          } else {
            publicIp = null;
          }
          if (cfg?.proto === 'pppoe' && !lv.up) {
            if (prevUp !== false) pppoeError = pppoeFailureReason(await getLog(80).catch(() => []));
          } else if (pppoeError) {
            pppoeError = '';
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS.wanStatus);
    return () => clearInterval(timer);
  });
  const dirty = $derived(cfg ? JSON.stringify(cfg) !== orig : false);
  const mtuNote = $derived(cfg ? mtuWarning(cfg.mtu) : '');

  async function apply(): Promise<boolean> {
    if (!cfg) return false;
    const snap = JSON.stringify(cfg);
    busy = true;
    try {
      return await applyWanRun($state.snapshot(cfg), {
        onStaged: () => {
          reviewOpen = false;
          orig = snap;
        },
        onKeep: () => {
          orig = snap;
          void load();
        },
        onRevert: load
      });
    } finally {
      busy = false;
    }
  }
  onDestroy(
    registerUnsavedGuard({
      label: 'Internet (WAN) settings',
      isDirty: () => !$session.readOnly && dirty,
      save: apply,
      discard: () => {
        if (orig) cfg = JSON.parse(orig);
      }
    })
  );

  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(reconnectTimer));
  async function doReconnect() {
    busy = true;
    try {
      await reconnectWan(cfg?.iface);
      toast(tr('wan.reconnecting', 'Reconnecting {v}…', { v: cfg?.iface || 'WAN' }), 'info');
      clearTimeout(reconnectTimer);
      // Skip the refresh while there are unsaved edits: it would overwrite them (C-21).
      reconnectTimer = setTimeout(() => {
        if (!dirty) void load();
      }, POLL_MS.wanReconnect);
    } catch {
      toast(tr('wan.couldNotReconnectWan', 'Could not reconnect WAN'), 'error');
    } finally {
      busy = false;
    }
  }

  async function runTest() {
    testing = true;
    pingResult = '';
    pingOk = null;
    try {
      const res = await testWanPing(PROBE_HOST);
      pingOk = res.ok;
      pingResult = pingText(res);
    } catch {
      pingOk = false;
      pingResult = 'Could not run ping test on the router.';
    } finally {
      testing = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('wan.howTheRouterConnectsTo', 'How the router connects to your internet provider.')}</p>
  </div>
</div>

{#if wanClash}
  <Notice class="u-max-w-720"><b>{tr('common.subnetConflict', 'Subnet conflict:')}</b> {wanClash}</Notice>
{/if}

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-40"></div>
      <div class="skel u-h-140"></div>
    </div>
  </div>
{:else if error || !cfg}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <WanLiveStatus
    {cfg}
    {live}
    {publicIp}
    {publicIpBusy}
    {testing}
    {busy}
    {pingResult}
    {pingOk}
    {pppoeError}
    {lookupPublicIp}
    onTest={runTest}
    onReconnect={doReconnect}
  />

  {#if cfg.wanDisabled}
    <div class="panel u-max-w-720">
      <div class="panel-b">
        <p class="u-m-0-0-8">
          <b>{tr('wan.theWanPortIsTurned', 'The WAN port is turned off on this router.')}</b> {tr('wan.itWorksAsAnAccess', 'It works as an access point and gets its internet through the LAN{v}.', { v: live?.gateway ? ` from ${live.gateway}` : '' })}
        </p>
        <p class="hint u-m-0">
          {tr('wan.toUseThisRouterS', 'To use this router\'s own internet connection again, change it back to Router mode in')} <button
            type="button"
            class="link-btn"
            onclick={() => go('wi-fi-mesh', 'operation-mode')}
          >
            {tr('wan.operationMode', 'Operation Mode')}
          </button>.
        </p>
      </div>
    </div>
  {:else}
    <WanForm bind:cfg {wanDevices} {dirty} {busy} onReview={() => void openReview()} />
  {/if}

  <LuciMap maxWidth="720px" rows={wanLuciRows(cfg.iface)} />
{/if}

<Modal
  open={reviewOpen}
  title={tr('wan.reviewInternetChanges', 'Review internet changes')}
  confirmLabel={tr('wan.applyWithRollbackTimer', 'Apply with rollback timer')}
  {busy}
  onConfirm={async () => {
    await apply();
  }}
  onCancel={() => {
    reviewOpen = false;
  }}
>
  <Facts wide class="u-mb-10">
    {#each reviewRows as d (d.label)}
      <dt>{d.label}</dt><dd><span class="was">{d.before}</span> → {d.after}</dd>
    {/each}
  </Facts>
  {#if mtuNote}<Notice tone="warn" class="u-mb-10">{mtuNote}</Notice>{/if}
  {#if reviewWarning}<Notice>{reviewWarning}</Notice>{/if}
  <p class="hint u-m-0">
    {tr('wan.theInternetConnectionRestartsIf', 'The internet connection restarts. If the router becomes unreachable, it restores the previous settings automatically.')}
  </p>
</Modal>
