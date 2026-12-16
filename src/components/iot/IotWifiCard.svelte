<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One IoT band: on/off, SSID, security, password, client isolation, QR and Apply.
  import type { IotNet } from '../../lib/iot';
  import { iotNetDirty, iotWifiProblem } from '../../lib/iotView';
  import { session } from '../../lib/stores';
  import { bandEncOptions, pwStrength } from '../../lib/wireless';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    net: IotNet;
    orig: IotNet | undefined;
    busy: boolean;
    onQr: () => void;
    onApply: () => void;
  }
  let { net = $bindable(), orig, busy, onQr, onApply }: Props = $props();

  const st = $derived(pwStrength(net.key));
</script>

<div class="gcard" class:off={net.disabled}>
  <div class="gc-top">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <b>{net.ssid || tr('iotWifiCard.iot', 'IoT')} · {net.bandLabel}</b>
      {#if net.band === '5'}
        <span class="statechip {net.disabled ? 'st-paused' : 'st-ok'}">
          {net.disabled ? tr('iotWifiCard.optionalOff', 'Optional (off)') : tr('iotWifiCard.optionalOn', 'Optional (on)')}
        </span>
      {/if}
    </div>
    <div style="display:flex;align-items:center;gap:8px">
      <button class="btn icon-only" type="button" onclick={onQr} title={tr('iotWifiCard.shareQrCode', 'Share QR Code')}>
        <Icon name="i-qr" size={14} />
      </button>
      <label class="toggle">
        <input
          type="checkbox"
          checked={!net.disabled}
          disabled={$session.readOnly}
          onchange={(e) => (net.disabled = !e.currentTarget.checked)}
        /><span class="track"></span><span class="knob"></span>
      </label>
    </div>
  </div>
  {#if net.band === '5'}
    <div class="hint" style="margin:2px 0 8px">
      {tr('iotWifiCard.keepDisabledUnlessYouHave', 'Keep disabled unless you have 5 GHz smart cameras or hubs — most IoT chips only join 2.4 GHz.')}
    </div>
  {/if}
  <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
    <div class="lbl">
      {tr('extend.hiddenNamePh', 'Network name (SSID)')}<Help
        text={tr('iotWifiCard.wiFiNameBroadcastFor', 'Wi-Fi name broadcast for smart devices. Visible SSID + WPA2-PSK gives the best IoT compatibility.')}
      />
    </div>
    <input type="text" bind:value={net.ssid} disabled={$session.readOnly} />
  </div>
  <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
    <div class="lbl">
      {tr('common.security', 'Security')} <Help text={tr('iotWifiCard.wpa2PskWorksWithAlmost', 'WPA2-PSK works with almost all smart plugs, bulbs, and legacy IoT chips.')} />
    </div>
    <select bind:value={net.encryption} disabled={$session.readOnly}>
      {#each bandEncOptions(net.band, net.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
    </select>
  </div>
  {#if net.encryption !== 'none' && net.encryption !== 'owe'}
    <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
      <div class="lbl">
        {tr('common.password', 'Password')} <span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span>
      </div>
      <PasswordInput bind:value={net.key} policy={true} style="width:100%" disabled={$session.readOnly ?? false} />
    </div>
  {/if}
  <div class="gc-meta">
    <label class="followlbl">
      <input type="checkbox" bind:checked={net.isolate} disabled={$session.readOnly} /> {tr('iotWifiCard.clientIsolationBlockIotIot', 'Client isolation (block IoT ↔ IoT)')}
    </label>
    <Help
      text={tr('iotWifiCard.keepsIotDevicesFromTalking', 'Keeps IoT devices from talking directly to one another over Wi-Fi. Uncheck only if a local hub needs direct Wi-Fi access to devices on this same SSID.')}
    />
  </div>
  {#if !$session.readOnly}
    <div style="display:flex;justify-content:flex-end">
      <button
        class="btn primary"
        onclick={onApply}
        disabled={!iotNetDirty(net, orig) || busy || Boolean(iotWifiProblem(net, orig))}
      >
        {tr('common.apply', 'Apply')}
      </button>
    </div>
  {/if}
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
