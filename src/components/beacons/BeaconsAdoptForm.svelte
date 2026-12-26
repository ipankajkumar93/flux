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
  <div class="statechip st-ok u-mb-10">{tr('beaconsAdoptForm.alreadyInApMode', 'Already in AP mode')}</div>
{/if}

<div class="form-row u-cols-1fr u-gap-6 u-p-8-0">
  <label class="lbl" for="beacon-ap-proto">{tr('beaconsAdoptForm.accessPointIp', 'Access Point IP')}</label>
  <select id="beacon-ap-proto" bind:value={apProto} disabled={joining} class="u-w-100p">
    <option value="static">{tr('common.fixedIpRecommended', 'Fixed IP (Recommended)')}</option>
    <option value="dhcp">{tr('beaconsAdoptForm.automaticDhcpFromGateway', 'Automatic (DHCP from Gateway)')}</option>
  </select>
</div>

{#if apProto === 'static'}
  <div class="form-row u-cols-1fr u-gap-6 u-p-8-0">
    <div class="u-flex u-items-center u-justify-space-between u-gap-8">
      <label class="lbl" for="beacon-ap-ip">{tr('beaconsAdoptForm.apLanIp', 'AP LAN IP')}</label>
      <div class="u-flex u-gap-6">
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
      class="mono u-w-100p"
      bind:value={apIp}
      readonly={!editApIp}
      disabled={joining}
    />
    {#if !isIpv4(apIp.trim())}
      <span class="hint u-c-crit-text">{tr('beaconsAdoptForm.enterAValidIpv4Address', 'Enter a valid IPv4 address.')}</span>
    {:else if adoptIpConflict !== 'ok'}
      <span class="hint u-c-crit-text">{conflictText(adoptIpConflict)}</span>
    {/if}
  </div>

  <div class="form-row u-cols-1fr u-gap-6 u-p-8-0">
    <div class="u-flex u-items-center u-justify-space-between u-gap-8">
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
      class="mono u-w-100p"
      bind:value={apGw}
      readonly={!editApGw}
      disabled={joining}
    />
    {#if adoptGwDiffers}
      <label class="hint u-c-warn-text u-flex u-gap-6 u-items-flex-start">
        <input type="checkbox" bind:checked={allowForeignGw} class="u-mt-2" />
        <span>{tr('beaconsAdoptForm.notThisMeshSGateway', 'Not this mesh\'s Gateway ({main_ip}); confirm to keep unreachable custom gateway.', { main_ip: joinPreview?.main_ip })}</span>
      </label>
    {/if}
  </div>
{/if}

<div class="ro-box u-w-100p u-mt-8">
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
