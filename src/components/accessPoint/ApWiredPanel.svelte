<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wired Access Point ("Dumb AP") settings: fixed address, WAN port in the LAN bridge, DHCP/firewall off.
  import type { ApState } from '../../lib/apMode';
  import type { ApLanForm } from '../../lib/accessPointView';
  import { AP_SUGGESTED_IP, OPENWRT_LAN_IP } from '../../lib/defaults';
  import { session } from '../../lib/stores';
  import { isIpv4, isIpv6 } from '../../lib/validate';
  import Help from '../Help.svelte';
  import TagInput from '../TagInput.svelte';

  interface Props {
    st: ApState;
    form: ApLanForm;
    busy: boolean;
    dirty: boolean;
    onSubmit: () => void;
    onDisable: () => void;
  }
  let { st, form = $bindable(), busy, dirty, onSubmit, onDisable }: Props = $props();
</script>

<div class="panel" style="max-width:760px">
  <div class="panel-h">
    <h2>{tr('apWiredPanel.wiredAccessPointSettings', 'Wired Access Point Settings')}</h2>
    <span class="sub">{tr('apWiredPanel.dumbAp', 'Dumb AP')}</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('apWiredPanel.routerAddressOnMainNetwork', 'Router address on main network')}<Help
          text={tr('apWiredPanel.fixedIpIsEasiestSo', 'Fixed IP is easiest so you always know which URL opens Flux. Automatic uses DHCP from your Gateway.')}
        />
      </div>
      <div class="ctl">
        <select bind:value={form.lanProto} disabled={$session.readOnly}>
          <option value="static">{tr('common.fixedIpRecommended', 'Fixed IP (Recommended)')}</option>
          <option value="dhcp" disabled>{tr('apWiredPanel.automaticFromGatewayDhcpNot', 'Automatic from Gateway (DHCP) - not available')}</option>
        </select>
      </div>
    </div>

    {#if form.lanProto === 'static'}
      <div class="form-row">
        <div class="lbl">{tr('common.routerAddress', 'Router address')}</div>
        <div class="ctl">
          <input
            type="text"
            class="mono"
            bind:value={form.lanIp}
            placeholder={AP_SUGGESTED_IP}
            disabled={$session.readOnly}
          /><span class="hint">{tr('apWiredPanel.pickAnUnusedIpOn', 'Pick an unused IP on your Gateway’s subnet')}</span>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.subnetMask', 'Subnet mask')}</div>
        <div class="ctl">
          <input type="text" class="mono" bind:value={form.lanNetmask} disabled={$session.readOnly} />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.gatewayAddress', 'Gateway address')}</div>
        <div class="ctl">
          <input
            type="text"
            class="mono"
            bind:value={form.lanGateway}
            placeholder={OPENWRT_LAN_IP}
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('apWiredPanel.dnsServerS', 'DNS server(s)')}</div>
        <div class="ctl">
          <TagInput
            bind:value={form.lanDns}
            sep=", "
            placeholder={OPENWRT_LAN_IP}
            validate={(v) => isIpv4(v) || isIpv6(v)}
            disabled={$session.readOnly ?? false}
          />
        </div>
      </div>
    {/if}

    <div class="form-row">
      <div class="lbl">
        {tr('apWiredPanel.includeWanPortAs', 'Include WAN port as')} <span style="white-space:nowrap">
          LAN/uplink<Help
            text={tr('apWiredPanel.addsTheRouterSWan', 'Adds the router\'s WAN Ethernet port into the main LAN bridge so you can plug the backhaul cable into ANY port.')}
          />
        </span>
      </div>
      <div class="ctl">
        {#if st.canBridgeWanPort}
          <label class="toggle">
            <input type="checkbox" bind:checked={form.includeWanPort} disabled={$session.readOnly} /><span class="track"
            ></span><span class="knob"></span>
          </label>
          <span class="hint">
            {tr('apWiredPanel.bridgesPort', 'Bridges port')} <code class="mono">{st.wanDevice}</code> {tr('apWiredPanel.into', 'into')} <code class="mono">{st.bridgeSection}</code>
          </span>
        {:else}
          <span class="hint">
            {tr('apWiredPanel.notApplicableOnThisHardware', 'Not applicable on this hardware — plug the cable from your Gateway into any')} <b>LAN</b> {tr('apWiredPanel.port', 'port.')}
          </span>
        {/if}
      </div>
    </div>

    <div class="form-row" style="border:0">
      <div class="lbl">
        {tr('apWiredPanel.turnOffDhcpFirewall', 'Turn off DHCP & firewall')}<Help
          text={tr('apWiredPanel.turnsOffDhcpv4Dhcpv6Odhcpd', 'Turns off DHCPv4, DHCPv6 (odhcpd), and firewall on this AP so your Gateway handles all IP addresses.')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={form.disableServices} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>

    <div class="ap-note">
      {tr('apWiredPanel.afterApplyingOpenFluxAt', 'After applying, open Flux at')} <b>
        {form.lanProto === 'static' ? `http://${form.lanIp}/flux/` : tr('apWiredPanel.theIpAssignedByYour', 'the IP assigned by your Gateway')}
      </b>
      {tr('apWiredPanel.andPlugTheEthernetCable', 'and plug the Ethernet cable from your Gateway into {v}.', { v: form.includeWanPort && st.canBridgeWanPort
        ? 'any Ethernet port'
        : 'a LAN port' })}
    </div>

    {#if !$session.readOnly}
      <div class="form-actions">
        {#if st.currentMode === 'wired_ap'}
          <button type="button" class="btn danger" disabled={busy} onclick={onDisable}> {tr('common.disable', 'Disable')} </button>
          <button type="button" class="btn primary" disabled={busy || !dirty} onclick={onSubmit}>
            {busy ? tr('common.updating', 'Updating…') : tr('common.update', 'Update')}
          </button>
        {:else}
          <button type="button" class="btn primary" disabled={busy} onclick={onSubmit}>
            {busy ? tr('apWiredPanel.switching', 'Switching…') : tr('apWiredPanel.enableWiredAccessPointMode', 'Enable Wired Access Point Mode')}
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .ap-note {
    margin-top: 14px;
    padding: 11px 14px;
    border-radius: 10px;
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
    font-size: 13.5px;
    line-height: 1.45;
  }
</style>
