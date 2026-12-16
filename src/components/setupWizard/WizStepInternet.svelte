<script lang="ts">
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
  <div class="lbl">Internet connection type</div>
  <div class="ctl">
    <select bind:value={wan.proto}>
      <option value="dhcp">Automatic (DHCP)</option><option value="pppoe">PPPoE (ISP login)</option><option
        value="static"
      >
        Static IP
      </option>{#if isOtherWanProto(wan.proto)}<option value={wan.proto}>{wan.proto}</option>{/if}
    </select>
  </div>
</div>
{#if wan.proto === 'pppoe'}
  <div class="form-row">
    <div class="lbl">PPPoE Username</div>
    <div class="ctl"><input type="text" bind:value={wan.username} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">PPPoE Password</div>
    <div class="ctl"><PasswordInput bind:value={wan.password} /></div>
  </div>
{:else if wan.proto === 'static'}
  <div class="form-row">
    <div class="lbl">IP address</div>
    <div class="ctl"><input type="text" bind:value={wan.ipaddr} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">Subnet mask</div>
    <div class="ctl"><input type="text" bind:value={wan.netmask} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">Gateway</div>
    <div class="ctl"><input type="text" bind:value={wan.gateway} /></div>
  </div>
{/if}
<div class="form-actions">
  <button class="btn" onclick={onBack}>‹ Back</button>
  <button class="btn primary" onclick={onNext}>Next: Wi-Fi ›</button>
</div>
