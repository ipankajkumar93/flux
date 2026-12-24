<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → IP & DHCP: router address, subnet mask, DHCP server, pool (last octets), lease time, Option 6.
  import Help from '../Help.svelte';
  import TagInput from '../TagInput.svelte';
  import { EXAMPLE } from '../../lib/defaults';
  import { isAdoptedAp, meshMembership, monitoredDhcpOff } from '../../lib/meshMembership';
  import Modal from '../Modal.svelte';
  import { session } from '../../lib/stores';
  import type { LanCfg } from '../../lib/lan';
  import { LEASE_PRESETS, leaseMatches } from '../../lib/lanView';
  import {
    dhcpOctetsToStartLimit,
    formatDhcpPoolRange,
    formatSubnetRange,
    isIntIn,
    isIpv4,
    isNetmask
  } from '../../lib/validate';

  interface Props {
    cfg: LanCfg;
    fromOctet: string;
    toOctet: string;
    poolBlock: string;
    poolCrossesBlock: boolean;
    poolPrefix: string;
    dirty: boolean;
    busy: boolean;
    onApply: () => void;
  }

  let {
    cfg = $bindable(),
    fromOctet = $bindable(),
    toOctet = $bindable(),
    poolBlock,
    poolCrossesBlock,
    poolPrefix,
    dirty,
    busy,
    onApply
  }: Props = $props();

  // HW-57: on a Monitored AP whose DHCP is off, the Gateway already hands out addresses on this LAN.
  // Turning DHCP on here asks first (two DHCP servers hand out conflicting addresses); still allowed.
  let confirmDhcpOn = $state(false);
  function onDhcpToggle(e: Event & { currentTarget: HTMLInputElement }) {
    const on = e.currentTarget.checked;
    if (on && !cfg.dhcp && $monitoredDhcpOff) {
      e.currentTarget.checked = false;
      confirmDhcpOn = true;
      return;
    }
    cfg.dhcp = on;
  }

  const addrOk = $derived(isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask));
  const poolCheck = $derived(
    cfg.dhcp && addrOk ? dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolBlock) : null
  );
  const fromInvalid = $derived(
    Boolean(
      cfg.dhcp &&
      addrOk &&
      (!isIntIn(fromOctet, 0, 255) || (poolCheck && !poolCheck.ok && poolCheck.error.startsWith('From')))
    )
  );
  const toInvalid = $derived(
    Boolean(
      cfg.dhcp &&
      addrOk &&
      (!isIntIn(toOctet, 0, 255) || (poolCheck && !poolCheck.ok && poolCheck.error.startsWith('To')))
    )
  );
  const poolText = $derived(
    poolCheck
      ? poolCheck.ok
        ? `${poolCheck.fromIp} – ${poolCheck.toIp}`
        : ''
      : formatDhcpPoolRange(cfg.ipaddr, cfg.netmask, cfg.start, cfg.limit)
  );

  function onPoolOctetInput() {
    const res = dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolBlock);
    if (res.ok) cfg = { ...cfg, start: res.start, limit: res.limit };
  }
</script>

<div class="panel" style="max-width:820px">
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('common.routerAddress', 'Router address')}<Help text={tr('lanIpTab.theRouterSOwnAddress', 'The router\'s own address on your network. Changing it disconnects you briefly.')} />
      </div>
      <div class="ctl"><input type="text" bind:value={cfg.ipaddr} disabled={$session.readOnly} /></div>
    </div>
    <div class="form-row">
      <div class="lbl">{tr('common.subnetMask', 'Subnet mask')}</div>
      <div class="ctl"><input type="text" bind:value={cfg.netmask} disabled={$session.readOnly} /></div>
    </div>
    {#if addrOk}
      <div class="form-row">
        <div class="lbl">
          {tr('lanIpTab.subnetDhcpRange', 'Subnet & DHCP range')}<Help
            text={tr('lanIpTab.liveIpv4RangeAndDhcp', 'Live IPv4 range and DHCP address pool calculated from your router address and mask.')}
          />
        </div>
        <div class="ctl">
          <div class="ro-box">
            <div class="ro-row">
              <span class="ro-tag">{tr('common.subnet', 'Subnet')}</span>
              <span class="ro-val mono">{formatSubnetRange(cfg.ipaddr, cfg.netmask)}</span>
            </div>
            <div class="ro-row">
              <span class="ro-tag">{tr('common.dhcpPool', 'DHCP pool')}</span>
              {#if !cfg.dhcp}
                <span class="ro-sub">{tr('lanIpTab.disabledDhcpv4Ipv6RaDhcpv6', 'Disabled (DHCPv4 & IPv6 RA/DHCPv6)')}</span>
              {:else if poolCheck && !poolCheck.ok}
                <span class="ro-val ro-err">{tr('lanIpTab.invalidRange', 'Invalid range')}</span>
              {:else}
                <span class="ro-val mono">{poolText || '—'}</span>
              {/if}
            </div>
          </div>
        </div>
      </div>
    {/if}
    <div class="form-row">
      <div class="lbl">
        {tr('lanIpTab.handOutAddressesDhcp', 'Hand out addresses (DHCP)')}<Help
          text={tr('lanIpTab.automaticallyGivesDevicesIpv4Dhcp', 'Automatically gives devices IPv4 (DHCP) and IPv6 (RA/DHCPv6) addresses. Turn off on a secondary Access Point.')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            checked={cfg.dhcp}
            onchange={onDhcpToggle}
            disabled={$session.readOnly || ($isAdoptedAp && !cfg.dhcp)}
          /><span class="track"></span><span class="knob"></span>
        </label>
        {#if $isAdoptedAp && !cfg.dhcp}<span
            class="statechip st-ok"
            title={tr('lanIpTab.theGatewayHandsOutAddresses', 'The Gateway hands out addresses on this network.')}
          >
            {tr('common.managedByGateway', 'Managed by Gateway')}
          </span>{/if}
      </div>
    </div>
    {#if cfg.dhcp}
      <div class="form-row">
        <div class="lbl">
          <label for="lan-dhcp-from">{tr('lanIpTab.from', 'From')}</label><Help
            text={tr('lanIpTab.firstIpv4AddressHandedOut', 'First IPv4 address handed out by DHCP (e.g. 192.168.1.100). The network prefix matches your Router address.')}
          />
        </div>
        <div class="ctl">
          <div class="ip-split" class:field-err={fromInvalid} class:disabled={$session.readOnly}>
            <span class="ip-prefix mono" aria-hidden="true">{poolPrefix}</span>
            <input
              id="lan-dhcp-from"
              type="text"
              class="mono"
              inputmode="numeric"
              maxlength="3"
              aria-label={`DHCP pool From last octet (${poolPrefix})`}
              bind:value={fromOctet}
              oninput={onPoolOctetInput}
              disabled={$session.readOnly || poolCrossesBlock}
            />
          </div>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          <label for="lan-dhcp-to">{tr('lanIpTab.to', 'To')}</label><Help
            text={tr('lanIpTab.lastIpv4AddressHandedOut', 'Last IPv4 address handed out by DHCP (e.g. 192.168.1.249). Must be within the same subnet and at or above From.')}
          />
        </div>
        <div class="ctl">
          <div class="ip-split" class:field-err={toInvalid} class:disabled={$session.readOnly}>
            <span class="ip-prefix mono" aria-hidden="true">{poolPrefix}</span>
            <input
              id="lan-dhcp-to"
              type="text"
              class="mono"
              inputmode="numeric"
              maxlength="3"
              aria-label={`DHCP pool To last octet (${poolPrefix})`}
              bind:value={toOctet}
              oninput={onPoolOctetInput}
              disabled={$session.readOnly || poolCrossesBlock}
            />
          </div>
        </div>
      </div>
      {#if poolCrossesBlock}
        <div class="top-banner banner-warn" role="note" style="margin:0 0 12px">
          {tr('lanIpTab.thisAddressPoolSpansMore', 'This address pool spans more than one block of 256 addresses ({v}), so it is kept as it is here. Change it in LuCI (Network → Interfaces → LAN → DHCP Server).', { v: formatDhcpPoolRange(
            cfg.ipaddr,
            cfg.netmask,
            cfg.start,
            cfg.limit
          ) })}
        </div>
      {/if}
      <div class="form-row">
        <div class="lbl">
          {tr('lanIpTab.leaseTime', 'Lease time')}<Help
            text={tr('lanIpTab.howLongADeviceKeeps', 'How long a device keeps its DHCP IP address before renewing (saved to OpenWrt as 1h, 12h, 24h, or 7d).')}
          />
        </div>
        <div class="ctl">
          <div class="seg seg-inline" role="group" aria-label={tr('lanIpTab.leaseTime', 'Lease time')}>
            {#each LEASE_PRESETS as p (p.value)}
              <button
                type="button"
                class:active={leaseMatches(cfg.leasetime, p.value)}
                aria-pressed={leaseMatches(cfg.leasetime, p.value)}
                disabled={$session.readOnly}
                onclick={() => (cfg = { ...cfg, leasetime: p.value })}
              >
                {p.label}
              </button>
            {/each}
          </div>
          {#if !LEASE_PRESETS.some((p) => leaseMatches(cfg.leasetime, p.value))}
            <span class="hint">{tr('lanIpTab.currentCustomValue', 'Current custom value:')} <span class="mono">{cfg.leasetime}</span></span>
          {/if}
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          {tr('lanIpTab.customDhcpDnsOption6', 'Custom DHCP DNS (Option 6)')}<Help
            text={tr('lanIpTab.optionalAdvertiseOtherDnsServers', 'Optional: advertise other DNS servers (like Pi-hole) to LAN clients instead of this router.')}
          />
        </div>
        <div class="ctl">
          <TagInput
            bind:value={cfg.dhcpDnsOption}
            sep=","
            placeholder={EXAMPLE.hostIp}
            validate={isIpv4}
            disabled={$session.readOnly ?? false}
          />
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}
      <div class="form-actions">
        <button class="btn primary" onclick={onApply} disabled={!dirty || busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button>
      </div>
    {/if}
  </div>
</div>

<Modal
  open={confirmDhcpOn}
  title={tr('lanIpTab.dhcpOnApTitle', 'Hand out addresses on this access point too?')}
  message={tr(
    'lanIpTab.dhcpOnApMsg',
    'The Gateway ({gatewayIp}) already hands out addresses on this network. With DHCP on here as well, two DHCP servers hand out conflicting addresses and devices can lose their connection. Turn it on only if this access point should run its own network.',
    { gatewayIp: $meshMembership.gatewayIp || tr('common.theGateway', 'the Gateway') }
  )}
  confirmLabel={tr('lanIpTab.dhcpOnApConfirm', 'Turn on DHCP')}
  danger
  onConfirm={() => {
    cfg.dhcp = true;
    confirmDhcpOn = false;
  }}
  onCancel={() => (confirmDhcpOn = false)}
/>

<style>
  .ip-split {
    display: inline-flex;
    align-items: stretch;
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: hidden;
    background: var(--panel);
    transition:
      border-color 0.15s,
      box-shadow 0.15s,
      background-color 0.15s;
  }
  :global(:root[data-theme='dark']) .ip-split:not(.disabled) {
    background: var(--bg);
    border-color: var(--line-strong);
  }
  .ip-split:focus-within:not(.disabled) {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .ip-split.field-err {
    border-color: var(--crit);
    box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.16);
  }
  .ip-split.disabled {
    background: var(--panel-2);
    opacity: 0.75;
  }
  .ip-prefix {
    display: inline-flex;
    align-items: center;
    padding: 10px 8px 10px 12px;
    background: var(--panel-2);
    color: var(--muted);
    border-right: 1px solid var(--line);
    font-size: 14px;
    user-select: none;
  }
  .ip-split input {
    width: 72px;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: transparent !important;
    padding: 10px 12px;
  }
  .seg-inline {
    margin: 0;
    justify-content: flex-start;
  }
  .seg-inline button {
    padding: 7px 14px;
  }
  .seg-inline button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
</style>
