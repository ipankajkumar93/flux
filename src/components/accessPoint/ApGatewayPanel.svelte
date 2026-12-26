<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Back to Gateway mode: the router address and subnet mask to restore.
  import type { ApState } from '../../lib/apMode';
  import { session } from '../../lib/stores';

  interface Props {
    st: ApState;
    restoreIp: string;
    restoreMask: string;
    busy: boolean;
    onSubmit: () => void;
  }
  let { st, restoreIp = $bindable(), restoreMask = $bindable(), busy, onSubmit }: Props = $props();
</script>

<div class="panel u-max-w-760">
  <div class="panel-h">
    <h2>{tr('apGatewayPanel.gatewayMode', 'Gateway Mode')}</h2>
    <span class="sub">{tr('apGatewayPanel.routerFirewall', 'Router + Firewall')}</span>
  </div>
  <div class="panel-b">
    <p class="u-mt-0 u-fs-13-5 u-c-ink-dim">
      {tr('apGatewayPanel.restoresThisDeviceAsA', 'Restores this device as a full router: turns on DHCP server on LAN, re-enables WAN / IPv6 / Firewall, removes any AP wireless uplink, and detaches any bridged WAN port back to WAN.')}
    </p>
    <div class="form-row">
      <div class="lbl">{tr('common.routerAddress', 'Router address')}</div>
      <div class="ctl u-flex-column u-items-flex-start u-gap-4">
        <input type="text" class="mono" bind:value={restoreIp} disabled={$session.readOnly} />
        {#if st.currentMode !== 'router' && st.lanGateway && restoreIp.trim() === st.lanGateway.trim()}
          <span class="hint u-c-warn-text">
            {tr('apGatewayPanel.matchesYourGatewayOnlyUse', 'Matches your Gateway ({lanGateway}) — only use this if disconnecting from the main network.', { lanGateway: st.lanGateway })}
          </span>
        {/if}
      </div>
    </div>
    <div class="form-row u-border-0">
      <div class="lbl">{tr('common.subnetMask', 'Subnet mask')}</div>
      <div class="ctl"><input type="text" class="mono" bind:value={restoreMask} disabled={$session.readOnly} /></div>
    </div>
    {#if !$session.readOnly}
      <div class="form-actions">
        <button type="button" class="btn primary" disabled={busy} onclick={onSubmit}>
          {busy ? tr('apGatewayPanel.restoring', 'Restoring…') : tr('apGatewayPanel.switchToGatewayMode', 'Switch to Gateway Mode')}
        </button>
      </div>
    {/if}
  </div>
</div>
