<script lang="ts">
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
  <div class="statechip st-ok" style="margin-bottom:10px">Already in AP mode</div>
{/if}

<div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
  <label class="lbl" for="beacon-ap-proto">Access Point IP</label>
  <select id="beacon-ap-proto" bind:value={apProto} disabled={joining} style="width:100%">
    <option value="static">Fixed IP (Recommended)</option>
    <option value="dhcp">Automatic (DHCP from Gateway)</option>
  </select>
</div>

{#if apProto === 'static'}
  <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <label class="lbl" for="beacon-ap-ip">AP LAN IP</label>
      <div style="display:flex;gap:6px">
        {#if !editApIp}
          <button class="btn sm ghost" type="button" onclick={() => (editApIp = true)} title="Edit LAN IP">
            ✎ Edit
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
            Auto-assign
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
      <span class="hint" style="color:var(--crit)">Enter a valid IPv4 address.</span>
    {:else if adoptIpConflict !== 'ok'}
      <span class="hint" style="color:var(--crit)">{conflictText(adoptIpConflict)}</span>
    {/if}
  </div>

  <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <label class="lbl" for="beacon-ap-gw">Gateway address</label>
      {#if !editApGw}
        <button class="btn sm ghost" type="button" onclick={() => (editApGw = true)} title="Edit Gateway address">
          ✎ Edit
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
      <label class="hint" style="color:var(--warn);display:flex;gap:6px;align-items:flex-start">
        <input type="checkbox" bind:checked={allowForeignGw} style="margin-top:2px" />
        <span>Not this mesh's Gateway ({joinPreview?.main_ip}); confirm to keep unreachable custom gateway.</span>
      </label>
    {/if}
  </div>
{/if}

<div class="ro-box" style="width:100%;margin-top:8px">
  <div class="ro-row">
    <span class="ro-tag">{alreadyAp ? '✓ Already set' : '⚙ Will change'}</span>
    <span class="ro-sub">DHCPv4 off, IPv6 RA / DHCPv6 / NDP off, WAN disabled &amp; firewall stopped</span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">⚙ Will sync</span>
    <span class="ro-sub">
      Wi-Fi ({(joinPreview?.ssid_names || []).join(', ') || 'Main SSID'}), country ({joinPreview?.country ||
        'Driver default'}), 802.11r, usteer, Gateway NTP &amp; timezone
    </span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">Pre-Adopt</span>
    <span class="ro-sub">Saves pre-Adopt UCI backup on router (non-conflicting restore supported on Remove/Leave)</span>
  </div>
</div>
