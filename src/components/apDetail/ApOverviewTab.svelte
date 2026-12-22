<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Overview tab: model, firmware, uptime, load, ports (with live activity LEDs), and the mode switch entry point.
  import { onDestroy, untrack } from 'svelte';
  import PortRack from '../PortRack.svelte';
  import { POLL_MS } from '../../lib/defaults';
  import { portActivity, sortPorts } from '../../lib/portView';
  import { clientLabelForMac } from '../../lib/overview';
  import { shortFirmware } from '../../lib/firmwareLabel';
  import {
    formatUptime,
    getClients,
    getHardwareTelemetry,
    getWan,
    type BoardInfo,
    type Client,
    type HardwareTelemetry
  } from '../../lib/net';
  import type { UbusClient } from '../../lib/ubus';
  import { session } from '../../lib/stores';

  interface Props {
    beaconIp: string;
    client: () => UbusClient;
    loading: boolean;
    board: BoardInfo | null;
    hw: HardwareTelemetry | null;
    uptimeSec: number;
    cpuUsedPct: number | null;
    memUsedPct: number;
    isMonitored: boolean;
    onOpenMode: () => void;
    onOpenHealth: ((ip: string) => void) | null;
  }

  let {
    beaconIp,
    client,
    loading,
    board,
    hw,
    uptimeSec,
    cpuUsedPct,
    memUsedPct,
    isMonitored,
    onOpenMode,
    onOpenHealth
  }: Props = $props();

  let livePorts = $state<HardwareTelemetry['ports']>([]);
  let portActive = $state<Record<string, boolean>>({});
  let prevTotals: Record<string, number> = {};
  let wanDevice = $state('');
  let clients = $state<Client[]>([]);
  let lastIp = '';
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let polling = false; // a slow AP must not pile up overlapping requests

  const labelForMac = (mac: string) => clientLabelForMac(clients, mac);
  const shownPorts = $derived(sortPorts(livePorts.length ? livePorts : (hw?.ports ?? []), wanDevice));

  async function pollPorts() {
    if (polling || (typeof document !== 'undefined' && document.hidden)) return;
    polling = true;
    try {
      const t = await getHardwareTelemetry(client());
      const act = portActivity(t.ports, prevTotals);
      prevTotals = act.totals;
      portActive = act.active;
      livePorts = t.ports;
    } catch {
      portActive = {};
    } finally {
      polling = false;
    }
  }

  async function loadPortContext() {
    const c = client();
    const [w, cl] = await Promise.all([
      getWan(c).catch(() => null),
      getClients(c).catch(() => [] as Client[])
    ]);
    wanDevice = w?.device || '';
    clients = cl;
  }

  $effect(() => {
    const ip = beaconIp;
    const ports = hw?.ports ?? [];
    if (ip !== lastIp) {
      lastIp = ip;
      prevTotals = {};
      portActive = {};
      livePorts = [];
      wanDevice = '';
      clients = [];
      untrack(() => {
        if (ports.length) {
          const init = portActivity(ports, {});
          prevTotals = init.totals;
          livePorts = ports;
        }
        void loadPortContext();
      });
    } else if (ports.length && livePorts.length === 0) {
      untrack(() => {
        const init = portActivity(ports, prevTotals);
        prevTotals = init.totals;
        portActive = init.active;
        livePorts = ports;
      });
    }
  });

  $effect(() => {
    const ip = beaconIp;
    if (!ip) return;
    pollTimer = setInterval(() => void pollPorts(), POLL_MS.wanStatus);
    return () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = undefined;
    };
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
  });
</script>

{#if loading}
  <div class="skel" style="height:120px"></div>
{:else}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(145px,1fr));margin-bottom:16px">
    <div class="tile">
      <div class="k">{tr('apOverviewTab.model', 'Model')}</div>
      <div class="v" style="font-size:14px">{board?.model || '—'}</div>
    </div>
    <div class="tile">
      <div class="k">{tr('common.firmware', 'Firmware')}</div>
      <div class="v" style="font-size:15px" title={board?.firmware || ''}>
        {board?.firmware ? shortFirmware(board.firmware) : '—'}
      </div>
    </div>
    <div class="tile">
      <div class="k">{tr('common.uptime', 'Uptime')}</div>
      <div class="v" style="font-size:15px">{formatUptime(uptimeSec)}</div>
    </div>
    <div class="tile">
      <div class="k">{tr('apOverviewTab.cpuRam', 'CPU / RAM')}</div>
      <div class="v" style="font-size:15px">{cpuUsedPct ?? '—'}% / {memUsedPct}%</div>
    </div>
  </div>

  {#if shownPorts.length}
    <h3 style="margin:0 0 8px;font-size:14px">{tr('common.physicalPorts', 'Physical Ports')}</h3>
    <!-- Same port graphic and live activity/labels as the Overview page (components/PortRack.svelte). -->
    <div style="margin-bottom:16px"><PortRack ports={shownPorts} {wanDevice} active={portActive} {labelForMac} /></div>
  {/if}

  <div class="form-row" style="border:0;padding-top:6px">
    <div class="lbl">
      {tr('apOverviewTab.beaconMode', 'Beacon mode')}
      <small>
        {isMonitored
          ? tr('apOverviewTab.monitoredApManagesItsOwn', 'Monitored AP manages its own Wi-Fi and DHCP/router settings.')
          : tr('apOverviewTab.adoptedApFollowsGatewayWi', 'Adopted AP follows Gateway Wi-Fi and stays in Wired AP bridge mode.')}
      </small>
    </div>
    <div class="ctl" style="gap:8px;flex-wrap:wrap">
      <button class="btn sm" type="button" disabled={$session.readOnly} onclick={onOpenMode}>
        {isMonitored ? tr('apOverviewTab.upgradeToAdoptedAp', 'Upgrade to Adopted AP') : tr('apOverviewTab.switchToMonitoredAp', 'Switch to Monitored AP')}
      </button>
      {#if onOpenHealth}
        <button class="btn sm" type="button" onclick={() => onOpenHealth?.(beaconIp)}>{tr('apOverviewTab.openConfigHealth', 'Open Config Health')}</button>
      {/if}
    </div>
  </div>
{/if}
