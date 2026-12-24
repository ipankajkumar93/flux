<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 2: WAN connection type and its PPPoE / static fields.
  const uid = $props.id();
  import { isOtherWanProto } from '../../lib/setupWizardView';
  import type { WanCfg } from '../../lib/wan';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    wan: WanCfg;
    /** Access point (HW-16): the WAN is off and internet arrives through the LAN; nothing to set. */
    fromLan?: boolean;
    gatewayIp?: string;
    onBack: () => void;
    onNext: () => void;
  }
  let { wan = $bindable(), fromLan = false, gatewayIp = '', onBack, onNext }: Props = $props();
</script>

{#if fromLan}
  <p style="margin:0 0 8px">
    <b>{tr('wan.theWanPortIsTurned', 'The WAN port is turned off on this router.')}</b>
    {tr('wan.itWorksAsAnAccess', 'It works as an access point and gets its internet through the LAN{v}.', { v: gatewayIp ? ` from ${gatewayIp}` : '' })}
  </p>
  <p class="hint" style="margin:0">{tr('wizStepInternet.nothingToSetHere', 'There is nothing to set here: the wizard leaves the internet connection as it is.')}</p>
{:else}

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
    <label class="lbl" for="{uid}-ppp-user">{tr('wizStepInternet.pppoeUsername', 'PPPoE Username')}</label>
    <div class="ctl"><input id="{uid}-ppp-user" type="text" autocomplete="off" bind:value={wan.username} /></div>
  </div>
  <div class="form-row">
    <label class="lbl" for="{uid}-ppp-pass">{tr('wizStepInternet.pppoePassword', 'PPPoE Password')}</label>
    <div class="ctl">
      <PasswordInput
        id="{uid}-ppp-pass"
        bind:value={wan.password}
        policy={false}
        placeholder={tr('common.pppoePasswordPlaceholder', 'Password from your ISP')}
        autocomplete="new-password"
      />
    </div>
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
{/if}
<div class="form-actions">
  <button class="btn" onclick={onBack}>{tr('common.back', '‹ Back')}</button>
  <button class="btn primary" onclick={onNext}>{tr('wizStepInternet.nextWiFi', 'Next: Wi-Fi ›')}</button>
</div>
