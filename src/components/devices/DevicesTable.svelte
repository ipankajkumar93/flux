<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → table (cards below 760 px): rename, static IP, block internet, kick from Wi-Fi, wake.
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import { bandClass, bandName, formatPortSpeed } from '../../lib/net';
  import { getDeviceStatusBadges, type DeviceRow } from '../../lib/devices';
  import type { FleetDeviceRow } from '../../lib/fleet';
  import type { LimitLookups } from '../../lib/devicesView';
  import { inspectedDeviceMac, session } from '../../lib/stores';
  import { monitoredDhcpOff } from '../../lib/meshMembership';
  import DeviceIpCell from './DeviceIpCell.svelte';
  import DeviceNameCell from './DeviceNameCell.svelte';

  interface Props {
    rows: FleetDeviceRow[];
    /** Rows before any filter: tells "none seen yet" from "none match". */
    total: number;
    limits: LimitLookups;
    /** MAC of the row with a request running ('' for none). */
    busy: string;
    /** MAC of the row being renamed ('' for none). */
    editing: string;
    draftName: string;
    apRoleCls: (ip: string) => string;
    onDraftIp: (mac: string, value: string) => void;
    onReserve: (r: FleetDeviceRow) => void;
    onUnreserve: (r: FleetDeviceRow) => void;
    onToggleBlock: (r: FleetDeviceRow) => void;
    doWake: (r: FleetDeviceRow) => void;
    doKick: (r: FleetDeviceRow) => void;
    onStartRename: (r: DeviceRow) => void;
    onSaveRename: (r: FleetDeviceRow) => void;
  }

  let {
    rows,
    total,
    limits,
    busy,
    editing = $bindable(),
    draftName = $bindable(),
    apRoleCls,
    onDraftIp,
    onReserve,
    onUnreserve,
    onToggleBlock,
    doWake,
    doKick,
    onStartRename,
    onSaveRename
  }: Props = $props();

  function handleDeviceRowClick(e: MouseEvent, mac: string) {
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, input, label, select, textarea, a, .renamebox')) return;
    inspectedDeviceMac.set(mac);
  }

  const badgesFor = (mac: string, blocked: boolean) =>
    getDeviceStatusBadges({
      blocked,
      parental: limits.parentalByMac[mac] ?? null,
      bandwidth: limits.bwByMac[mac] ?? null
    });
</script>

<div class="u-ox-auto">
  <table class="clients devtable">
    <thead>
      <tr>
        <th>{tr('common.device', 'Device')}</th>
        <th>{tr('common.apNode', 'AP / Node')}</th>
        <th>{tr('common.connection', 'Connection')}</th>
        <th>
          {tr('common.staticIp', 'Static IP')}<Help
            text={tr('devicesTable.alwaysGiveThisDeviceThe', 'Always give this device the same local address. Useful for port forwarding, printers, servers and NAS.')}
          />
        </th>
        <th class="u-text-center">
          {tr('devicesTable.blockInternet', 'Block internet')}<Help
            text={tr('devicesTable.cutsThisDeviceOffFrom', 'Cuts this device off from the internet (it can still reach the router). Toggle back any time.')}
          />
        </th>
        <th class="u-text-right">
          {tr('common.actions', 'Actions')}<Help text={tr('devicesTable.sendWakeOnLanOr', 'Send Wake-on-LAN or kick a Wi-Fi device off the network.')} />
        </th>
      </tr>
    </thead>
    <tbody>
      {#each rows as r (r.mac)}
        {@const macKey = r.mac.toUpperCase()}
        {@const badges = badgesFor(macKey, r.blocked)}
        <tr
          class:offline={!r.online}
          class:sel={$inspectedDeviceMac?.toUpperCase() === macKey}
          onclick={(e) => handleDeviceRowClick(e, r.mac)}
        >
          <td>
            <DeviceNameCell
              {r}
              {badges}
              busy={busy === r.mac}
              bind:editing
              bind:draftName
              {onStartRename}
              {onSaveRename}
            />
          </td>
          <td class="dev-td-ap">
            <span class={apRoleCls(r.apIp)}>{r.apName}</span>
            {#if r.vlanId !== '—'}
              <span class="statechip st-sched u-ml-4">VLAN {r.vlanId}</span>
            {/if}
            {#if r.portLabel}
              <div class="hint mono u-fs-11-5 u-mt-3">
                {r.portLabel}{r.linkSpeedMbps ? ` · ${formatPortSpeed(r.linkSpeedMbps)}` : ''}
              </div>
            {:else if r.downMbps != null || r.upMbps != null}
              <div class="hint mono u-fs-11-5 u-mt-3">
                {tr('devicesTable.mbps', '↓ {v} · ↑ {v2} Mbps', { v: r.downMbps ?? 0, v2: r.upMbps ?? 0 })}
              </div>
            {/if}
          </td>
          <td class="dev-td-conn">
            {#if r.online}
              <span class="bandchip {bandClass[r.band]}">{bandName[r.band]}</span>
              <div class="hint mono u-mt-3">{r.ip}</div>
            {:else}
              <span class="hint">{r.ip || '—'}</span>
            {/if}
          </td>
          <td class="dev-td-ip">
            <DeviceIpCell {r} busy={busy === r.mac} {onDraftIp} {onReserve} {onUnreserve} />
          </td>
          <td class="dev-td-block u-text-center">
            <span class="mob-lbl">{tr('devicesTable.blockInternet', 'Block internet')}</span>
            <label class="toggle">
              <input
                type="checkbox"
                aria-label={`Block internet for ${r.name}`}
                checked={r.blocked}
                onchange={() => onToggleBlock(r)}
                disabled={$session.readOnly || busy === r.mac || ($monitoredDhcpOff && !r.blocked)}
                title={$monitoredDhcpOff && !r.blocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
              />
              <span class="track"></span><span class="knob"></span>
            </label>
          </td>
          <td class="dev-td-act u-text-right u-ws-nowrap">
            {#if r.ifname && !$session.readOnly}
              <button
                class="btn sm danger"
                onclick={() => doKick(r)}
                disabled={busy === r.mac}
                title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
              >
                <Icon name="i-wifi" size={14} /> {tr('common.kick', 'Kick')}
              </button>
            {/if}
            <button
              class="btn sm wake"
              onclick={() => doWake(r)}
              disabled={$session.readOnly || busy === r.mac}
              title={tr('common.wakeOnLan', 'Wake-on-LAN')}
            >
              <Icon name="i-power" size={14} /> {tr('common.wake', 'Wake')}
            </button>
          </td>
        </tr>
      {/each}
      {#if !total}
        <tr><td colspan="6" class="u-c-muted u-p-22">{tr('devicesTable.noDevicesSeenYet', 'No devices seen yet.')}</td></tr>
      {:else if !rows.length}
        <tr><td colspan="6" class="u-c-muted u-p-22">{tr('devicesTable.noDevicesMatchThisFilter', 'No devices match this filter.')}</td></tr>
      {/if}
    </tbody>
  </table>
</div>

<style>
  .devtable td {
    vertical-align: middle;
  }
  .mob-lbl {
    display: none;
  }
  @media (max-width: 760px) {
    .devtable thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    .devtable tbody {
      display: grid;
      gap: 10px;
      padding: 12px;
    }
    .devtable tbody tr {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px 12px;
      padding: 13px 14px;
      border: 1px solid var(--line);
      border-radius: 13px;
      background: var(--panel);
      box-shadow: var(--shadow-sm);
    }
    .devtable tbody td {
      padding: 0;
      border-bottom: 0;
    }
    .devtable tbody td:first-child {
      grid-column: 1 / -1;
    }
    .devtable tbody td.dev-td-conn {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .devtable tbody td.dev-td-block {
      display: flex;
      align-items: center;
      gap: 8px;
      justify-content: flex-end;
      text-align: left !important;
    }
    .mob-lbl {
      display: inline;
      font-size: 12.5px;
      color: var(--muted);
      font-weight: 600;
    }
    .devtable tbody td.dev-td-ip {
      grid-column: 1 / -1;
    }
    .devtable tbody td.dev-td-act {
      grid-column: 1 / -1;
      display: flex;
      gap: 8px;
      justify-content: flex-end;
      text-align: left !important;
      padding-top: 8px;
      border-top: 1px solid var(--line-soft);
    }
    .devtable tbody td.dev-td-act .btn {
      flex: 1;
      min-width: 0;
    }
  }
</style>
