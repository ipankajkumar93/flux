<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Guest Wi-Fi header: subnet-clash banner, all-bands on/off, active count and Delete SSID.
  import type { GuestNet } from '../../lib/guest';
  import { guestActiveChip } from '../../lib/guestView';
  import { session } from '../../lib/stores';
  import { bandActivitySummary } from '../../lib/wireless';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    guests: GuestNet[];
    originals: GuestNet[];
    subnetIp: string;
    subnetClash: string;
    suggestedFreeIp: string;
    busy: boolean;
    onMoveSubnet: () => void;
    onToggle: (enabled: boolean) => void;
    onDelete: () => void;
  }
  let { guests, originals, subnetIp, subnetClash, suggestedFreeIp, busy, onMoveSubnet, onToggle, onDelete }: Props =
    $props();

  const enabledCount = $derived(guests.filter((g) => !g.disabled).length);
</script>

{#if subnetClash}
  <div class="caution" style="max-width:720px;margin-bottom:16px;justify-content:space-between;flex-wrap:wrap;gap:12px">
    <span>
      <b>{tr('common.subnetConflict', 'Subnet conflict:')}</b> {tr('guestMasterCard.guestWiFi', 'Guest Wi-Fi (')}<span class="mono">{subnetIp}/24</span>{tr('guestMasterCard.overlaps', ') overlaps')}
      <span class="mono">{subnetClash}</span>.
    </span>
    {#if !$session.readOnly && suggestedFreeIp}
      <button class="btn sm primary" type="button" disabled={busy} onclick={onMoveSubnet}>
        {tr('guestMasterCard.moveTo24', 'Move to {suggestedFreeIp}/24', { suggestedFreeIp })}
      </button>
    {/if}
  </div>
{/if}
<div class="panel" style="margin-bottom:18px;max-width:720px">
  <div class="panel-b master-toggle-card">
    <div class="master-toggle-info">
      <span class="hcard-ic tone-good" style="width:34px;height:34px;border-radius:10px" aria-hidden="true">
        <Icon name="i-guest" size={18} />
      </span>
      <div>
        <h2 style="margin:0;font-size:15.5px;font-weight:700">
          {tr('common.guestWiFi', 'Guest Wi-Fi')} <Help text={tr('guestMasterCard.turnAllGuestWiFi', 'Turn all guest Wi-Fi networks on or off together.')} />
        </h2>
        <div class="hint" style="margin-top:2px">
          {bandActivitySummary(originals.length ? originals : guests, 'guest Wi-Fi')}
        </div>
      </div>
    </div>
    <div class="master-toggle-ctl">
      <span class="statechip {enabledCount > 0 ? 'st-ok' : 'st-sched'}">
        {guestActiveChip(enabledCount, guests.length)}
      </span>
      <label class="toggle">
        <input aria-label={tr('guestMasterCard.enableAllGuestNetworks', 'Enable all guest networks')}
          type="checkbox"
          checked={enabledCount > 0}
          disabled={busy || $session.readOnly}
          onchange={(e) => onToggle(e.currentTarget.checked)}
        />
        <span class="track"></span><span class="knob"></span>
      </label>
      {#if !$session.readOnly}
        <button class="btn sm danger" type="button" disabled={busy} onclick={onDelete}>{tr('common.deleteSsid', 'Delete SSID')}</button>
      {/if}
    </div>
  </div>
</div>

<style>
  .master-toggle-card {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 14px 28px;
    text-align: center;
    padding: 16px 20px;
  }
  .master-toggle-info {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .master-toggle-ctl {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 14px;
  }
</style>
