<script lang="ts">
  // Beacon detail → Overview tab: model, firmware, uptime, load, ports, and the mode switch entry point.
  import PortRack from '../PortRack.svelte';
  import { sortPorts } from '../../lib/portView';
  import { shortFirmware } from '../../lib/firmwareLabel';
  import { formatUptime, type BoardInfo, type HardwareTelemetry } from '../../lib/net';
  import { session } from '../../lib/stores';

  interface Props {
    beaconIp: string;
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
</script>

{#if loading}
  <div class="skel" style="height:120px"></div>
{:else}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(145px,1fr));margin-bottom:16px">
    <div class="tile">
      <div class="k">Model</div>
      <div class="v" style="font-size:14px">{board?.model || '—'}</div>
    </div>
    <div class="tile">
      <div class="k">Firmware</div>
      <div class="v" style="font-size:15px" title={board?.firmware || ''}>
        {board?.firmware ? shortFirmware(board.firmware) : '—'}
      </div>
    </div>
    <div class="tile">
      <div class="k">Uptime</div>
      <div class="v" style="font-size:15px">{formatUptime(uptimeSec)}</div>
    </div>
    <div class="tile">
      <div class="k">CPU / RAM</div>
      <div class="v" style="font-size:15px">{cpuUsedPct ?? '—'}% / {memUsedPct}%</div>
    </div>
  </div>

  {#if hw?.ports?.length}
    <h3 style="margin:0 0 8px;font-size:14px">Physical Ports</h3>
    <!-- Same port graphic as the Overview page (components/PortRack.svelte). -->
    <div style="margin-bottom:16px"><PortRack ports={sortPorts(hw.ports)} /></div>
  {/if}

  <div class="form-row" style="border:0;padding-top:6px">
    <div class="lbl">
      Beacon mode
      <small>
        {isMonitored
          ? 'Monitored AP manages its own Wi-Fi and DHCP/router settings.'
          : 'Adopted AP follows Gateway Wi-Fi and stays in Wired AP bridge mode.'}
      </small>
    </div>
    <div class="ctl" style="gap:8px;flex-wrap:wrap">
      <button class="btn sm" type="button" disabled={$session.readOnly} onclick={onOpenMode}>
        {isMonitored ? 'Upgrade to Adopted AP' : 'Switch to Monitored AP'}
      </button>
      {#if onOpenHealth}
        <button class="btn sm" type="button" onclick={() => onOpenHealth?.(beaconIp)}>Open Config Health</button>
      {/if}
    </div>
  </div>
{/if}
