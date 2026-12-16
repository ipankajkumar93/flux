<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Join modal, Adopt: this router's LAN address and gateway as a Wired Access Point, and what will change.
  import { isIpv4 } from '../../lib/validate';
  import type { ApState } from '../../lib/apMode';
  import { conflictText, type JoinPreview } from '../../lib/beaconsView';

  interface Props {
    joinPreview: JoinPreview | null;
    apState: ApState | null;
    joining: boolean;
    apProto: 'static' | 'dhcp';
    apIp: string;
    apGw: string;
    editApIp: boolean;
    editApGw: boolean;
    allowForeignGw: boolean;
    adoptIpConflict: string;
    adoptGwDiffers: boolean;
  }

  let {
    joinPreview,
    apState,
    joining,
    apProto = $bindable(),
    apIp = $bindable(),
    apGw = $bindable(),
    editApIp = $bindable(),
    editApGw = $bindable(),
    allowForeignGw = $bindable(),
    adoptIpConflict,
    adoptGwDiffers
  }: Props = $props();

  let alreadyAp = $derived(Boolean(joinPreview?.already_ap_mode || apState?.currentMode === 'wired_ap'));
</script>

{#if alreadyAp}
  <div class="statechip st-ok" style="margin-bottom:10px">{tr('beaconsAdoptForm.alreadyInApMode', 'Already in AP mode')}</div>
{/if}

<div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
  <label class="lbl" for="beacon-ap-proto">{tr('beaconsAdoptForm.accessPointIp', 'Access Point IP')}</label>
  <select id="beacon-ap-proto" bind:value={apProto} disabled={joining} style="width:100%">
    <option value="static">{tr('common.fixedIpRecommended', 'Fixed IP (Recommended)')}</option>
    <option value="dhcp">{tr('beaconsAdoptForm.automaticDhcpFromGateway', 'Automatic (DHCP from Gateway)')}</option>
  </select>
</div>

{#if apProto === 'static'}
  <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <label class="lbl" for="beacon-ap-ip">{tr('beaconsAdoptForm.apLanIp', 'AP LAN IP')}</label>
      <div style="display:flex;gap:6px">
        {#if !editApIp}
          <button class="btn sm ghost" type="button" onclick={() => (editApIp = true)} title={tr('beaconsAdoptForm.editLanIp', 'Edit LAN IP')}>
            {tr('beaconsAdoptForm.edit', '✎ Edit')}
          </button>
        {/if}
        {#if joinPreview && adoptIpConflict !== 'ok'}
          {@const jp = joinPreview}
          <button
            class="btn sm"
            type="button"
            onclick={() => {
              apIp = jp.suggested_ip;
              editApIp = true;
            }}
          >
            {tr('beaconsAdoptForm.autoAssign', 'Auto-assign')}
          </button>
        {/if}
      </div>
    </div>
    <input
      id="beacon-ap-ip"
      type="text"
      class="mono"
      bind:value={apIp}
      readonly={!editApIp}
      disabled={joining}
      style="width:100%"
    />
    {#if !isIpv4(apIp.trim())}
      <span class="hint" style="color:var(--crit-text)">{tr('beaconsAdoptForm.enterAValidIpv4Address', 'Enter a valid IPv4 address.')}</span>
    {:else if adoptIpConflict !== 'ok'}
      <span class="hint" style="color:var(--crit-text)">{conflictText(adoptIpConflict)}</span>
    {/if}
  </div>

  <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <label class="lbl" for="beacon-ap-gw">{tr('common.gatewayAddress', 'Gateway address')}</label>
      {#if !editApGw}
        <button class="btn sm ghost" type="button" onclick={() => (editApGw = true)} title={tr('beaconsAdoptForm.editGatewayAddress', 'Edit Gateway address')}>
          {tr('beaconsAdoptForm.edit', '✎ Edit')}
        </button>
      {/if}
    </div>
    <input
      id="beacon-ap-gw"
      type="text"
      class="mono"
      bind:value={apGw}
      readonly={!editApGw}
      disabled={joining}
      style="width:100%"
    />
    {#if adoptGwDiffers}
      <label class="hint" style="color:var(--warn-text);display:flex;gap:6px;align-items:flex-start">
        <input type="checkbox" bind:checked={allowForeignGw} style="margin-top:2px" />
        <span>{tr('beaconsAdoptForm.notThisMeshSGateway', 'Not this mesh\'s Gateway ({main_ip}); confirm to keep unreachable custom gateway.', { main_ip: joinPreview?.main_ip })}</span>
      </label>
    {/if}
  </div>
{/if}

<div class="ro-box" style="width:100%;margin-top:8px">
  <div class="ro-row">
    <span class="ro-tag">{alreadyAp ? tr('beaconsAdoptForm.alreadySet', '✓ Already set') : tr('beaconsAdoptForm.willChange', '⚙ Will change')}</span>
    <span class="ro-sub">{tr('beaconsAdoptForm.dhcpv4OffIpv6RaDhcpv6', 'DHCPv4 off, IPv6 RA / DHCPv6 / NDP off, WAN disabled & firewall stopped')}</span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('beaconsAdoptForm.willSync', '⚙ Will sync')}</span>
    <span class="ro-sub">
      {tr('beaconsAdoptForm.wiFiCountry80211r', 'Wi-Fi ({v}), country ({v2}), 802.11r, usteer, Gateway NTP & timezone', { v: (joinPreview?.ssid_names || []).join(', ') || 'Main SSID', v2: joinPreview?.country ||
        'Driver default' })}
    </span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('beaconsAdoptForm.preAdopt', 'Pre-Adopt')}</span>
    <span class="ro-sub">{tr('beaconsAdoptForm.savesPreAdoptUciBackup', 'Saves pre-Adopt UCI backup on router (non-conflicting restore supported on Remove/Leave)')}</span>
  </div>
</div>
