<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 4: what will be applied, the Wi-Fi QR code, Save & Apply.
  import { wifiQrPayload } from '../../lib/qr';
  import { bandsText } from '../../lib/setupWizardView';
  import type { WifiRadio } from '../../lib/wireless';
  import Icon from '../Icon.svelte';
  import QrCode from '../QrCode.svelte';

  interface Props {
    hostname: string;
    zonename: string;
    countryText: string;
    proto: string;
    hasRadios: boolean;
    selectedRadios: WifiRadio[];
    ssid: string;
    wifiKey: string;
    wifiEnc: string;
    busy: boolean;
    onBack: () => void;
    onFinish: () => void;
  }
  let {
    hostname,
    zonename,
    countryText,
    proto,
    hasRadios,
    selectedRadios,
    ssid,
    wifiKey,
    wifiEnc,
    busy,
    onBack,
    onFinish
  }: Props = $props();
</script>

<div style="display:grid;gap:14px">
  <div class="ro-box" style="width:100%">
    <div class="ro-row"><span class="ro-tag">{tr('common.hostname', 'Hostname')}</span><span class="ro-val mono">{hostname}</span></div>
    <div class="ro-row"><span class="ro-tag">{tr('common.timeZone', 'Time zone')}</span><span class="ro-val">{zonename}</span></div>
    <div class="ro-row"><span class="ro-tag">{tr('common.countryRegion', 'Country / region')}</span><span class="ro-val">{countryText}</span></div>
    <div class="ro-row"><span class="ro-tag">{tr('common.internet', 'Internet')}</span><span class="ro-val mono">{proto.toUpperCase()}</span></div>
    {#if hasRadios}
      <div class="ro-row">
        <span class="ro-tag">{tr('wizSummary.wiFiBands', 'Wi-Fi bands')}</span><span class="ro-val">{bandsText(selectedRadios) || '—'}</span>
      </div>
      <div class="ro-row"><span class="ro-tag">{tr('wizSummary.wiFiName', 'Wi-Fi name')}</span><span class="ro-val mono">{ssid}</span></div>
    {/if}
  </div>
  {#if hasRadios}
    <div style="display:flex;justify-content:center;padding:8px 0">
      <QrCode value={wifiQrPayload(ssid, wifiKey, wifiEnc)} size={150} label={tr('wizSummary.wiFiQrCode', 'Wi-Fi QR Code')} />
    </div>
  {/if}
  <div class="hint">{tr('wizSummary.settingsWillApplyWithAuto', 'Settings will apply with auto-rollback protection so you cannot lock yourself out.')}</div>
</div>
<div class="form-actions">
  <button class="btn" onclick={onBack}>{tr('common.back', '‹ Back')}</button>
  <button class="btn primary" onclick={onFinish} disabled={busy}>
    <Icon name="i-check" size={16} />
    {busy ? tr('common.applying', 'Applying…') : tr('wizSummary.saveApply', 'Save & Apply')}
  </button>
</div>
