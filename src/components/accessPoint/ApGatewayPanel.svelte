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

<div class="panel" style="max-width:760px">
  <div class="panel-h">
    <h2>{tr('apGatewayPanel.gatewayMode', 'Gateway Mode')}</h2>
    <span class="sub">{tr('apGatewayPanel.routerFirewall', 'Router + Firewall')}</span>
  </div>
  <div class="panel-b">
    <p style="margin-top:0;font-size:13.5px;color:var(--ink-dim)">
      {tr('apGatewayPanel.restoresThisDeviceAsA', 'Restores this device as a full router: turns on DHCP server on LAN, re-enables WAN / IPv6 / Firewall, removes any AP wireless uplink, and detaches any bridged WAN port back to WAN.')}
    </p>
    <div class="form-row">
      <div class="lbl">{tr('common.routerAddress', 'Router address')}</div>
      <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:4px">
        <input type="text" class="mono" bind:value={restoreIp} disabled={$session.readOnly} />
        {#if st.currentMode !== 'router' && st.lanGateway && restoreIp.trim() === st.lanGateway.trim()}
          <span class="hint" style="color:var(--warn-text)">
            {tr('apGatewayPanel.matchesYourGatewayOnlyUse', 'Matches your Gateway ({lanGateway}) — only use this if disconnecting from the main network.', { lanGateway: st.lanGateway })}
          </span>
        {/if}
      </div>
    </div>
    <div class="form-row" style="border:0">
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
