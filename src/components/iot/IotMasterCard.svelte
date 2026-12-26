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
  <div class="caution u-max-w-720 u-mb-16 u-justify-space-between u-flex-wrap u-gap-12">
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
<div class="panel u-mb-18 u-max-w-720">
  <div class="panel-b master-toggle-card">
    <div class="master-toggle-info">
      <span class="hcard-ic tone-warn u-w-34 u-h-34 u-radius-10" aria-hidden="true">
        <Icon name="i-cpu" size={18} />
      </span>
      <div>
        <h2 class="u-m-0 u-fs-15-5 u-fw-700">
          {tr('common.iotWiFi', 'IoT Wi-Fi')} <Help
            text={tr('iotMasterCard.turns24GhzIot', 'Turns 2.4 GHz IoT Wi-Fi on or turns all IoT bands off. Optional 5 GHz keeps its own switch below.')}
          />
        </h2>
        <div class="hint u-mt-2">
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
