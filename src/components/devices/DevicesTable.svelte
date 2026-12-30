<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → table (cards below 760 px): rename, static IP, kick from Wi-Fi, wake. A click opens the drawer (block, pause, limits).
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import { bandClass, bandName, formatPortSpeed } from '../../lib/net';
  import { getDeviceStatusBadges, type DeviceRow } from '../../lib/devices';
  import type { FleetDeviceRow } from '../../lib/fleet';
  import type { LimitLookups } from '../../lib/devicesView';
  import { inspectedDeviceMac, session } from '../../lib/stores';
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

<div class="u-ox-auto dev-wrap">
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
          <td class="dev-td-act u-text-right u-ws-nowrap">
            <div class="dev-acts">
              {#if r.ifname && !$session.readOnly}
                <button
                  class="btn sm kick"
                  onclick={() => doKick(r)}
                  disabled={busy === r.mac}
                  title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
                >
                  <Icon name="i-wifi-off" size={14} /> {tr('common.kick', 'Kick')}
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
            </div>
          </td>
        </tr>
      {/each}
      {#if !total}
        <tr><td colspan="5" class="u-c-muted u-p-22">{tr('devicesTable.noDevicesSeenYet', 'No devices seen yet.')}</td></tr>
      {:else if !rows.length}
        <tr><td colspan="5" class="u-c-muted u-p-22">{tr('devicesTable.noDevicesMatchThisFilter', 'No devices match this filter.')}</td></tr>
      {/if}
    </tbody>
  </table>
</div>

<style>
  .devtable td {
    vertical-align: middle;
  }
  .dev-wrap {
    container-type: inline-size;
  }
  .dev-acts {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
  }
  /* Room to breathe: the columns share the width, so the actions do not drift away from the rest. */
  @container (min-width: 1080px) {
    .devtable th {
      padding: 13px 20px;
    }
    .devtable td {
      padding: 17px 20px;
    }
    .devtable th:nth-child(1) {
      width: 29%;
    }
    .devtable th:nth-child(2) {
      width: 19%;
    }
    .devtable th:nth-child(3) {
      width: 15%;
    }
    .devtable td :global(.cname) {
      gap: 14px;
    }
  }
  /* Little room (a tablet next to the menu): Kick above Wake, so nothing is cut off. */
  @container (min-width: 716px) and (max-width: 1079.9px) {
    .devtable th,
    .devtable td {
      padding-inline: 8px;
    }
    .dev-acts {
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
      width: fit-content;
      margin-left: auto;
    }
    .dev-acts .btn {
      min-width: 84px;
      padding-inline: 10px;
    }
  }
  /* One card per device where the table does not fit: phones, and small windows next to the menu. */
  @container (max-width: 715.9px) {
    .devtable thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    /* An unseen button must not take the focus: it scrolls the page out of place. */
    .devtable thead :global(.help) {
      display: none;
    }
    .devtable tbody {
      display: grid;
      gap: 10px;
      padding: 12px;
    }
    .devtable tbody tr {
      /* Access point and connection share a line when both fit; nothing is cut off when they do not. */
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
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
      max-width: 100%;
    }
    .devtable tbody td:first-child {
      flex: 0 0 100%;
    }
    .devtable tbody td.dev-td-conn {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .devtable tbody td.dev-td-ip {
      flex: 0 0 100%;
    }
    .devtable tbody td.dev-td-act {
      flex: 0 0 100%;
      text-align: left !important;
      padding-top: 8px;
      border-top: 1px solid var(--line-soft);
    }
    .dev-acts .btn {
      flex: 1;
      min-width: 0;
    }
  }
</style>
