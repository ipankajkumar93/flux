<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Logs & Clock tab: recent log lines, router time, and clock/country sync.
  import { untrack } from 'svelte';
  import { getLog, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type LogEntry } from '../../lib/net';
  import { loadLan } from '../../lib/lan';
  import { configureBeaconTimeAndCountry, readRouterTimeState, type RouterTimeState } from '../../lib/timeSync';
  import { readGatewayMainWifiProfile } from '../../lib/meshSync';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';
  import Loading from '../Loading.svelte';

  interface Props {
    client: () => UbusClient;
    gatewayIp: string;
    reloadToken: number;
  }

  let { client, gatewayIp, reloadToken }: Props = $props();

  let logs = $state<LogEntry[]>([]);
  let timeState = $state<RouterTimeState | null>(null);
  let loadingDiag = $state(false);
  let syncingClock = $state(false);

  async function loadDiagTab() {
    loadingDiag = true;
    try {
      const c = client();
      const [lg, tm] = await Promise.all([
        getLog(120, c).catch(() => [] as LogEntry[]),
        readRouterTimeState((obj, meth, p, opts) => c.call(obj, meth, p, opts)).catch(() => null)
      ]);
      logs = lg;
      timeState = tm;
    } finally {
      loadingDiag = false;
    }
  }

  async function doSyncClockAndCountry() {
    if ($session.readOnly || syncingClock) return;
    syncingClock = true;
    try {
      const gw = await readGatewayMainWifiProfile().catch(() => null);
      // Without the Gateway profile the country would read as empty and be deleted from the beacon's radios.
      if (!gw) throw new Error(tr('apDiagTab.couldNotReadTheGateway', 'Could not read the Gateway Wi-Fi settings, so nothing was changed.'));
      const sysGw = await loadLan().catch(() => null);
      const gwIp = gatewayIp || sysGw?.ipaddr || '';
      await configureBeaconTimeAndCountry(
        {
          gatewayIp: gwIp,
          country: gw?.country ?? '',
          applyTimezone: false,
          applyCountry: true
        },
        client()
      );
      toast(tr('apDiagTab.clockWiFiCountrySynced', 'Clock & Wi-Fi country synced with Gateway.'), 'success');
      await loadDiagTab();
    } catch (e) {
      toast(errorText(e, tr('apDiagTab.couldNotSyncBeaconClock', 'Could not sync beacon clock')), 'error');
    } finally {
      syncingClock = false;
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadDiagTab());
  });
</script>

{#if loadingDiag}
  <Loading at="ap-diagnostics" />
{:else}
  <div class="form-row">
    <div class="lbl">
      {tr('apDiagTab.beaconClockTimeSync', 'Beacon Clock & Time Sync')}
      <small>
        {#if timeState}
          {tr('apDiagTab.sDriftFromBrowser', '{v} · {v2}s drift from browser', { v: timeState.routerEpochSec > 1_700_000_000
            ? new Date(timeState.routerEpochSec * 1000).toLocaleString()
            : 'Clock unset', v2: Math.abs(timeState.driftSec) })}
        {:else}
          {tr('apDiagTab.clockStateUnavailable', 'Clock state unavailable')}
        {/if}
      </small>
    </div>
    <div class="ctl">
      <button
        class="btn sm primary"
        type="button"
        disabled={syncingClock || $session.readOnly}
        onclick={doSyncClockAndCountry}
      >
        {syncingClock ? tr('common.syncing', 'Syncing…') : tr('apDiagTab.syncClockCountry', 'Sync Clock & Country')}
      </button>
    </div>
  </div>

  <h3 class="u-m-12-0-8 u-fs-14">{tr('apDiagTab.recentSystemLog', 'Recent System Log')}</h3>
  <div
    class="logbox u-max-h-240 u-overflow-auto u-font-family-font-mono u-fs-12 u-p-10 u-border-1-solid-line u-radius-10"
  >
    {#if !logs.length}
      <span class="hint">{tr('apDiagTab.noRecentLogLines', 'No recent log lines.')}</span>
    {:else}
      {#each logs.slice(-50) as l, i (i)}
        <div class={logLevelClass(l.priority)}>
          <span class="u-opacity-0-6">{formatClock(logTimeMs(l.time))} [{LOG_LEVELS[l.priority] || l.priority}]</span>
          {l.msg}
        </div>
      {/each}
    {/if}
  </div>
{/if}
