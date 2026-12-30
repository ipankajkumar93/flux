<script lang="ts">
  import Facts from '../Facts.svelte';
  import { tr } from '../../lib/i18n';
  // IoT firewall choices (LAN → IoT, internet), the read-only address/DHCP box and advanced details.
  import type { IotPolicy } from '../../lib/iot';
  import { session } from '../../lib/stores';
  import { formatDhcpPoolRange, subnetParts, maskToPrefix } from '../../lib/validate';
  import Help from '../Help.svelte';

  interface Props {
    policy: IotPolicy;
    dirty: boolean;
    busy: boolean;
    onApply: () => void;
  }
  let { policy = $bindable(), dirty, busy, onApply }: Props = $props();
  const subnet = $derived(subnetParts(policy.subnetIp, policy.netmask));
</script>

<div class="panel u-max-w-720 u-mt-18">
  <div class="panel-h">
    <h2>{tr('iotPolicyPanel.iotFirewallIsolation', 'IoT Firewall & Isolation')}</h2>
    <span class="sub mono">{policy.subnetIp}/24</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('iotPolicyPanel.allowMainLanIotOne', 'Allow Main LAN → IoT (one-way)')}
        <Help
          text={tr('iotPolicyPanel.letsYourPhonesAndComputers', 'Lets your phones and computers on Main Wi-Fi connect to IoT devices, while IoT devices still cannot initiate connections back to Main LAN or Guest Wi-Fi.')}
        />
        <small>{tr('iotPolicyPanel.yourMainDevicesCanTalk', 'Your main devices can talk to IoT gadgets, not vice versa')}</small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" aria-label={tr('iotPolicyPanel.allowMainLanIotOne', 'Allow Main LAN → IoT (one-way)')} bind:checked={policy.allowLanToIot} disabled={busy || $session.readOnly} />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('iotPolicyPanel.internetAccess', 'Internet access')}
        <Help
          text={tr('iotPolicyPanel.turnOffForLocalOnly', 'Turn off for Local-Only mode (e.g. IP cameras or Tasmota/ESPHome sensors) so IoT gadgets cannot connect to the internet.')}
        />
        <small>
          {policy.allowWan
            ? tr('iotPolicyPanel.cloudSmartDevicesCanReach', 'Cloud smart devices can reach the internet')
            : tr('iotPolicyPanel.localOnlyInternetBlockedFor', 'Local-only: internet blocked for IoT devices')}
        </small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" aria-label={tr('iotPolicyPanel.internetAccess', 'Internet access')} bind:checked={policy.allowWan} disabled={busy || $session.readOnly} />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('iotPolicyPanel.searching', 'Casting, AirPlay and printer search')}
        <small>
          {tr(
            'iotPolicyPanel.searchingWhy',
            'Apps on the main Wi-Fi do not find devices here by themselves. Keep a TV, speaker or printer on the main Wi-Fi, or enter its IP address in the app.'
          )}
        </small>
      </div>
      <div class="ctl"><span class="statechip st-paused">{tr('iotPolicyPanel.notForwarded', 'Not forwarded')}</span></div>
    </div>

    <div class="form-row u-border-bottom-0">
      <div class="lbl">
        {tr('iotPolicyPanel.alwaysBlockedFromIot', 'Always blocked from IoT')}
        <small>{tr('iotPolicyPanel.routerAdminFluxLuciSsh', 'Router admin (Flux, LuCI, SSH), IoT → Main/Guest LAN initiation, and UPnP port forwarding')}</small>
      </div>
      <div class="ctl"><span class="statechip st-ok">{tr('iotPolicyPanel.protected', 'Protected')}</span></div>
    </div>

    {#if !$session.readOnly}
      <div class="u-flex u-justify-flex-end u-mt-10">
        <button class="btn primary" type="button" onclick={onApply} disabled={!dirty || busy}>
          {tr('iotPolicyPanel.applyRestrictions', 'Apply restrictions')}
        </button>
      </div>
    {/if}
  </div>
</div>

<div class="panel u-max-w-720 u-mt-18">
  <div class="panel-h">
    <h2>{tr('iotPolicyPanel.ipDhcpRange', 'IP & DHCP range')}</h2>
    <Help text={tr('iotPolicyPanel.routerAddressIpv4SubnetAnd', 'Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to IoT Wi-Fi.')} />
    <span class="sub mono">{policy.zoneName || tr('iotPolicyPanel.iot', 'iot')}</span>
  </div>
  <div class="panel-b">
    <Facts>
      <dt>{tr('common.routerAddress', 'Router address')}</dt>
      <dd>{policy.subnetIp ? `${policy.subnetIp}/${maskToPrefix(policy.netmask)}` : '—'}</dd>
      <dt>{tr('common.subnet', 'Subnet')}</dt>
      <dd>{subnet.net || '—'}{#if subnet.range}<small>{subnet.range}</small>{/if}</dd>
      <dt>{tr('common.dhcpPool', 'DHCP pool')}</dt>
        {#if policy.dhcpDisabled}
          <dd class="quiet">{tr('common.disabled', 'Disabled')}</dd>
        {:else}
          <dd>{formatDhcpPoolRange(policy.subnetIp, policy.netmask, policy.dhcpStart, policy.dhcpLimit) || '—'}</dd>
        {/if}
    </Facts>
  </div>
</div>

<details class="adv u-max-w-720 u-mt-18">
  <summary>{tr('common.advancedDetails', 'Advanced details')}</summary>
  <div class="advb">
    {tr('iotPolicyPanel.iotSsidsAttachToBridge', 'IoT SSIDs attach to bridge')} <span class="mono">{tr('iotPolicyPanel.brIot', 'br-iot')}</span> {tr('iotPolicyPanel.on', 'on')} <span class="mono">{policy.subnetIp}/24</span> {tr('iotPolicyPanel.with', 'with')}
    <span class="mono">802.11r</span>
    {tr('iotPolicyPanel.andPmf', 'and PMF (')}<span class="mono">{tr('iotPolicyPanel.ieee80211w', 'ieee80211w')}</span>{tr('iotPolicyPanel.offForLegacySmartHome', ') off for legacy smart-home compatibility. Firewall zone')}
    <span class="mono">{policy.zoneName}</span>
    {tr('iotPolicyPanel.sets', 'sets')} <span class="mono">input=REJECT</span> {tr('iotPolicyPanel.dhcpDnsOnlyAnd', '(DHCP/DNS only) and')} <span class="mono">forward=REJECT</span>{tr('iotPolicyPanel.optionallyAllowing', ', optionally allowing')} <span class="mono">{tr('iotPolicyPanel.wan', '{zoneName} → wan', { zoneName: policy.zoneName })}</span>
    {tr('iotPolicyPanel.andOneWay', 'and one-way')} <span class="mono">{tr('iotPolicyPanel.lan', 'lan → {zoneName}', { zoneName: policy.zoneName })}</span>.
  </div>
</details>
