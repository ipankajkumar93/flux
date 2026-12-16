<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 2: WAN connection type and its PPPoE / static fields.
  import { isOtherWanProto } from '../../lib/setupWizardView';
  import type { WanCfg } from '../../lib/wan';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    wan: WanCfg;
    onBack: () => void;
    onNext: () => void;
  }
  let { wan = $bindable(), onBack, onNext }: Props = $props();
</script>

<div class="form-row">
  <div class="lbl">{tr('wizStepInternet.internetConnectionType', 'Internet connection type')}</div>
  <div class="ctl">
    <select bind:value={wan.proto}>
      <option value="dhcp">{tr('wizStepInternet.automaticDhcp', 'Automatic (DHCP)')}</option><option value="pppoe">{tr('wizStepInternet.pppoeIspLogin', 'PPPoE (ISP login)')}</option><option
        value="static"
      >
        {tr('common.staticIp', 'Static IP')}
      </option>{#if isOtherWanProto(wan.proto)}<option value={wan.proto}>{wan.proto}</option>{/if}
    </select>
  </div>
</div>
{#if wan.proto === 'pppoe'}
  <div class="form-row">
    <div class="lbl">{tr('wizStepInternet.pppoeUsername', 'PPPoE Username')}</div>
    <div class="ctl"><input type="text" bind:value={wan.username} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">{tr('wizStepInternet.pppoePassword', 'PPPoE Password')}</div>
    <div class="ctl"><PasswordInput bind:value={wan.password} /></div>
  </div>
{:else if wan.proto === 'static'}
  <div class="form-row">
    <div class="lbl">{tr('common.ipAddress', 'IP address')}</div>
    <div class="ctl"><input type="text" bind:value={wan.ipaddr} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">{tr('common.subnetMask', 'Subnet mask')}</div>
    <div class="ctl"><input type="text" bind:value={wan.netmask} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">{tr('common.gateway', 'Gateway')}</div>
    <div class="ctl"><input type="text" bind:value={wan.gateway} /></div>
  </div>
{/if}
<div class="form-actions">
  <button class="btn" onclick={onBack}>{tr('common.back', '‹ Back')}</button>
  <button class="btn primary" onclick={onNext}>{tr('wizStepInternet.nextWiFi', 'Next: Wi-Fi ›')}</button>
</div>
