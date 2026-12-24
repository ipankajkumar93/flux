<script lang="ts">
  import { tr } from '../../lib/i18n';
  // First-time IoT Wi-Fi setup: LAN → IoT, internet access and an optional custom subnet.
  import { session } from '../../lib/stores';
  import { isIpv4 } from '../../lib/validate';
  import Help from '../Help.svelte';

  interface Props {
    autoSubnetIp: string;
    allowLan: boolean;
    allowWan: boolean;
    subnetIp: string;
    busy: boolean;
    onSetup: () => void;
  }
  let {
    autoSubnetIp,
    allowLan = $bindable(),
    allowWan = $bindable(),
    subnetIp = $bindable(),
    busy,
    onSetup
  }: Props = $props();
</script>

<div class="panel" style="max-width:720px">
  <div class="panel-b" style="padding:28px 24px">
    <p style="margin:0 0 6px;font-weight:700;font-size:15px">{tr('iotSetup.noIotWiFiNetwork', 'No IoT Wi-Fi network yet')}</p>
    <p class="hint" style="margin:0 0 18px">
      {tr('iotSetup.createsA24Ghz', 'Creates a 2.4 GHz WPA2 network for maximum smart-home compatibility (5 GHz stays off unless you enable it). Router admin access, UPnP, and IoT → Main LAN connections are blocked automatically.')}
    </p>
    <div
      style="display:grid;gap:10px;margin-bottom:18px;padding:12px 14px;border:1px solid var(--line);border-radius:10px"
    >
      <label class="followlbl">
        <input type="checkbox" bind:checked={allowLan} disabled={busy || $session.readOnly} aria-labelledby="iot-allow-lan" />
        <span id="iot-allow-lan">{tr('iotSetup.allowMainLanIotOne', 'Allow Main LAN → IoT (one-way)')}</span>
        <Help
          text={tr('iotSetup.phonesAndHomeHubsOn', 'Phones and home hubs on Main Wi-Fi can talk to IoT devices, while IoT devices still cannot initiate connections back to Main LAN.')}
        />
      </label>
      <label class="followlbl">
        <input type="checkbox" bind:checked={allowWan} disabled={busy || $session.readOnly} aria-labelledby="iot-allow-wan" />
        <span id="iot-allow-wan">{tr('iotSetup.allowInternetAccessUncheckFor', 'Allow Internet access (uncheck for Local-Only cameras/sensors)')}</span>
        <Help
          text={tr('iotSetup.mostCloudSmartPlugsNeed', 'Most cloud smart plugs need internet. Uncheck if your IoT devices should only work locally without cloud access.')}
        />
      </label>
    </div>
    <details class="adv" style="margin-bottom:16px">
      <summary>{tr('iotSetup.customIotSubnetOptionalAuto', 'Custom IoT subnet (optional · auto: {autoSubnetIp}/24)', { autoSubnetIp })}</summary>
      <div class="advb">
        <div class="form-row" style="border:0;padding:4px 0">
          <div class="lbl">
            {tr('iotSetup.iotRouterAddress24', 'IoT router address (/24)')}
            <small>{tr('iotSetup.automaticallyChosenSoItNever', 'Automatically chosen so it never overlaps your main LAN, WAN, VPN, or Guest subnets.')}</small>
          </div>
          <div class="ctl">
            <input
              type="text"
              class="mono"
              bind:value={subnetIp}
              placeholder={autoSubnetIp}
              disabled={busy || $session.readOnly}
            />
          </div>
        </div>
      </div>
    </details>
    <button
      class="btn primary"
      onclick={onSetup}
      disabled={busy || $session.readOnly || (Boolean(subnetIp.trim()) && !isIpv4(subnetIp))}
    >
      {busy ? tr('common.creating', 'Creating…') : tr('iotSetup.createIotWiFi', 'Create IoT Wi-Fi')}
    </button>
  </div>
</div>

<style>
  .followlbl {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    color: var(--ink-dim);
  }
</style>
