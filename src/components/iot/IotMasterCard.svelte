<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Subnet-conflict notice and the IoT Wi-Fi master switch with Delete SSID.
  import type { IotNet, IotPolicy } from '../../lib/iot';
  import { session } from '../../lib/stores';
  import { bandActivitySummary } from '../../lib/wireless';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    nets: IotNet[];
    origNets: IotNet[];
    policy: IotPolicy;
    busy: boolean;
    onMoveSubnet: () => void;
    onToggle: (enabled: boolean) => void;
    onDelete: () => void;
  }
  let { nets, origNets, policy, busy, onMoveSubnet, onToggle, onDelete }: Props = $props();

  const enabledCount = $derived(nets.filter((n) => !n.disabled).length);
</script>

{#if policy.subnetClash}
  <div class="caution" style="max-width:720px;margin-bottom:16px;justify-content:space-between;flex-wrap:wrap;gap:12px">
    <span>
      <b>{tr('common.subnetConflict', 'Subnet conflict:')}</b> {tr('iotMasterCard.iotWiFi', 'IoT Wi-Fi (')}<span class="mono">{policy.subnetIp}/24</span>{tr('iotMasterCard.overlaps', ') overlaps')}
      <span class="mono">{policy.subnetClash}</span>.
    </span>
    {#if !$session.readOnly && policy.suggestedFreeIp}
      <button class="btn sm primary" type="button" disabled={busy} onclick={onMoveSubnet}>
        {tr('iotMasterCard.moveTo24', 'Move to {suggestedFreeIp}/24', { suggestedFreeIp: policy.suggestedFreeIp })}
      </button>
    {/if}
  </div>
{/if}
<div class="panel" style="margin-bottom:18px;max-width:720px">
  <div class="panel-b master-toggle-card">
    <div class="master-toggle-info">
      <span class="hcard-ic tone-warn" style="width:34px;height:34px;border-radius:10px" aria-hidden="true">
        <Icon name="i-cpu" size={18} />
      </span>
      <div>
        <h2 style="margin:0;font-size:15.5px;font-weight:700">
          {tr('common.iotWiFi', 'IoT Wi-Fi')} <Help
            text={tr('iotMasterCard.turns24GhzIot', 'Turns 2.4 GHz IoT Wi-Fi on or turns all IoT bands off. Optional 5 GHz keeps its own switch below.')}
          />
        </h2>
        <div class="hint" style="margin-top:2px">
          {bandActivitySummary(origNets.length ? origNets : nets, 'IoT Wi-Fi', ['5'])}
        </div>
      </div>
    </div>
    <div class="master-toggle-ctl">
      <span class="statechip {enabledCount > 0 ? 'st-ok' : 'st-sched'}">{enabledCount > 0 ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>
      <label class="toggle">
        <input aria-label={tr('iotMasterCard.enableIotWiFi', 'Enable IoT Wi-Fi')}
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
