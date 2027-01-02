<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → Active Leases: search and "Make static" (table on desktop, cards on mobile).
  import { go, session } from '../../lib/stores';
  import type { ActiveLease } from '../../lib/lan';
  import { reserveIp } from '../../lib/devices';
  import { failText, toast } from '../../lib/toast';
  import { filterLeases, leaseExpiresText } from '../../lib/lanView';
  import { meshMembership, staticLeasePlace } from '../../lib/meshMembership';
  import StaticOnGateway from '../StaticOnGateway.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';

  interface Props {
    leases: ActiveLease[];
    busy: boolean;
    /** Kept by the page so the search survives switching tabs. */
    query: string;
    onReload: () => Promise<void>;
  }

  let { leases, busy = $bindable(), query = $bindable(), onReload }: Props = $props();

  async function makeStatic(l: ActiveLease) {
    busy = true;
    try {
      await reserveIp(l.mac, l.ip, l.hostname || l.mac, null);
      toast(tr('lan.fixedIpSaved', 'Fixed IP {ip} saved', { ip: l.ip }));
      await onReload();
    } catch (e) {
      toast(failText(tr('lan.couldNotSaveFixedIp', 'Could not save fixed IP'), e), 'error');
    } finally {
      busy = false;
    }
  }

  const filtered = $derived(filterLeases(leases, query));
  const emptyText = $derived(query.trim() ? 'No matching DHCP leases.' : 'No active DHCP leases.');
  /** Adopted AP: "Make static" would write a reservation no client uses; point to the Gateway instead. */
  const place = $derived(staticLeasePlace($meshMembership));
  const canMakeStatic = $derived(place === 'here' && !$session.readOnly);
</script>

<div class="panel">
  <div class="panel-h">
    <div class="u-flex u-items-center u-gap-10 u-flex-wrap">
      <h2>{tr('lanLeasesTab.activeDhcpLeases', 'Active DHCP Leases')}</h2>
      <span class="statechip st-ok"><PrivateNumbers text={tr('lanLeasesTab.active', '{count} active', { count: leases.length })} /></span>
    </div>
    <div class="leases-head-actions u-ml-auto u-flex u-items-center u-gap-10 u-flex-wrap">
      {#if leases.length > 0}
        <input
          class="tsearch"
          type="search"
          placeholder={tr('lanLeasesTab.searchHostIpOrMac', 'Search host, IP or MAC…')}
          bind:value={query}
          aria-label={tr('lanLeasesTab.searchDhcpLeases', 'Search DHCP leases')}
        />
      {/if}
      {#if place === 'gateway'}
        <StaticOnGateway />
      {:else}
        <button class="btn sm primary leases-act-btn" type="button" onclick={() => go('devices', 'static-ip')}>
          {tr('lanLeasesTab.staticDevices', 'Static devices')}
        </button>
      {/if}
    </div>
  </div>
  <div class="tbl-desktop u-ox-auto">
    <table class="clients leases-tbl">
      <thead>
        <tr>
          <th>{tr('common.hostname', 'Hostname')}</th><th>{tr('common.ipAddress2', 'IP Address')}</th><th>MAC</th><th>{tr('lanLeasesTab.expires2', 'Expires')}</th><th>{tr('common.action', 'Action')}</th>
        </tr>
      </thead>
      <tbody>
        {#each filtered as l, i (i)}
          <tr class="u-cursor-default">
            <td><b>{l.hostname || tr('lanLeasesTab.unnamed', '(unnamed)')}</b></td>
            <td class="mono">{l.ip}</td>
            <td class="mono hint">{l.mac}</td>
            <td class="mono hint">{leaseExpiresText(l.expiresSec)}</td>
            <td>
              {#if canMakeStatic}
                <button class="btn sm good leases-act-btn" onclick={() => void makeStatic(l)} disabled={busy}>{tr('lanLeasesTab.makeStatic', 'Make static')}</button>
              {/if}
            </td>
          </tr>
        {/each}
        {#if !filtered.length}<tr><td colspan="5" class="u-c-muted u-p-22">{emptyText}</td></tr>{/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each filtered as l, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <b>{l.hostname || tr('lanLeasesTab.unnamed', '(unnamed)')}</b>
          <span class="chip mono">{l.ip}</span>
        </div>
        <div class="mcard-meta mono">
          <span>{l.mac}</span>
          <span>{tr('lanLeasesTab.expires', 'Expires: {v}', { v: leaseExpiresText(l.expiresSec) })}</span>
        </div>
        {#if canMakeStatic}
          <div class="mcard-actions">
            <button class="btn sm good" onclick={() => void makeStatic(l)} disabled={busy}>{tr('lanLeasesTab.makeStatic', 'Make static')}</button>
          </div>
        {/if}
      </div>
    {/each}
    {#if !filtered.length}<div class="mcard-empty">{emptyText}</div>{/if}
  </div>
</div>

<style>
  /* Match .panel-h horizontal padding (20px) so Hostname and right-aligned Action column sit flush with header controls. */
  .leases-tbl th:first-child,
  .leases-tbl td:first-child {
    padding-left: 20px;
  }
  .leases-tbl th:last-child,
  .leases-tbl td:last-child {
    padding-right: 20px;
    text-align: right;
    white-space: nowrap;
    width: 1%;
  }
  .leases-act-btn {
    min-width: 128px;
  }
  .leases-head-actions {
    justify-content: flex-end;
  }
</style>
