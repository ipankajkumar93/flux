<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 4: what will be applied (one section per step, with a way back to it), the Wi-Fi QR code, Save & Apply.
  import { wifiQrPayload } from '../../lib/qr';
  import { bandsText } from '../../lib/setupWizardView';
  import type { WanCfg } from '../../lib/wan';
  import type { WifiRadio } from '../../lib/wireless';
  import Icon from '../Icon.svelte';
  import QrCode from '../QrCode.svelte';

  interface Props {
    hostname: string;
    zonename: string;
    countryText: string;
    /** A new admin password was typed in step 1. */
    newPassword?: boolean;
    wan: WanCfg;
    /** HW-16: an access point's internet comes through the LAN; Wi-Fi may be the Gateway's or off. */
    fromLan?: boolean;
    wifiMode?: 'own' | 'gateway' | 'off';
    /** Wi-Fi is off now and these choices turn it on. */
    turnOn?: boolean;
    hasRadios: boolean;
    selectedRadios: WifiRadio[];
    ssid: string;
    wifiKey: string;
    wifiEnc: string;
    encText: string;
    busy: boolean;
    onEdit: (step: 1 | 2 | 3) => void;
    onBack: () => void;
    onFinish: () => void;
  }
  let {
    hostname,
    zonename,
    countryText,
    newPassword = false,
    wan,
    fromLan = false,
    wifiMode = 'own',
    turnOn = false,
    hasRadios,
    selectedRadios,
    ssid,
    wifiKey,
    wifiEnc,
    encText,
    busy,
    onEdit,
    onBack,
    onFinish
  }: Props = $props();

  type Row = [label: string, value: string];
  interface Section {
    step: 1 | 2 | 3;
    title: string;
    icon: string;
    tone: string;
    rows: Row[];
    /** false: the step has nothing to set on this router. */
    edit: boolean;
    chip?: string;
  }

  const protoText = $derived(
    wan.proto === 'dhcp'
      ? tr('wizStepInternet.automaticDhcp', 'Automatic (DHCP)')
      : wan.proto === 'pppoe'
        ? tr('wizStepInternet.pppoeIspLogin', 'PPPoE (ISP login)')
        : wan.proto === 'static'
          ? tr('common.staticIp', 'Static IP')
          : wan.proto
  );
  const ownWifi = $derived(wifiMode === 'own' && hasRadios);

  function internetRows(): Row[] {
    const connection = tr('wizSummary.connection', 'Connection');
    if (fromLan) return [[connection, tr('wizSummary.throughTheLan', 'Through the LAN (unchanged)')]];
    const rows: Row[] = [[connection, protoText]];
    if (wan.proto === 'pppoe') rows.push([tr('common.username', 'Username'), wan.username]);
    if (wan.proto === 'static') rows.push([tr('common.ipAddress', 'IP address'), wan.ipaddr], [tr('common.gateway', 'Gateway'), wan.gateway]);
    return rows;
  }
  function wifiRows(): Row[] {
    const status = tr('common.status', 'Status');
    if (wifiMode === 'gateway') return [[status, tr('common.managedByGateway', 'Managed by Gateway')]];
    if (wifiMode === 'off') return [[status, tr('wizSummary.wiFiOffUnchanged', 'Off (unchanged)')]];
    return [
      [tr('wizSummary.wiFiName', 'Wi-Fi name'), ssid],
      [tr('wizSummary.wiFiBands', 'Wi-Fi bands'), bandsText(selectedRadios)],
      [tr('common.security', 'Security'), encText]
    ];
  }

  const sections = $derived.by(() => {
    const router: Row[] = [
      [tr('common.hostname', 'Hostname'), hostname],
      [tr('common.timeZone', 'Time zone'), zonename],
      [tr('common.countryRegion', 'Country / region'), countryText]
    ];
    if (newPassword) router.push([tr('wizSummary.adminPassword', 'Password'), tr('wizSummary.willBeChanged', 'Will be changed')]);
    const all: Section[] = [
      { step: 1, title: tr('wizSummary.router', 'Router'), icon: 'i-admin', tone: 'slate', rows: router, edit: true },
      { step: 2, title: tr('common.internet', 'Internet'), icon: 'i-wan', tone: 'good', rows: internetRows(), edit: !fromLan }
    ];
    if (hasRadios || wifiMode !== 'own')
      all.push({
        step: 3,
        title: tr('wizSummary.wiFi', 'Wi-Fi'),
        icon: 'i-wifi',
        tone: 'cyan',
        rows: wifiRows(),
        edit: ownWifi,
        ...(turnOn && ownWifi ? { chip: tr('wizSummary.willBeTurnedOn', 'Will be turned on') } : {})
      });
    return all;
  });
</script>

<div class="wiz-sum">
<div class="cols" class:with-qr={ownWifi}>
  <div class="secs">
    {#each sections as s (s.step)}
      <section aria-labelledby="wiz-sum-{s.step}">
        <span class="hcard-ic tone-{s.tone}" aria-hidden="true"><Icon name={s.icon} size={18} /></span>
        <div class="head">
          <h3 id="wiz-sum-{s.step}">{s.title}</h3>
          {#if s.chip}<span class="statechip st-ok">{s.chip}</span>{/if}
          {#if s.edit}
            <button class="btn sm" aria-label={tr('wizSummary.editSection', 'Edit {v}', { v: s.title })} disabled={busy} onclick={() => onEdit(s.step)}>
              <Icon name="i-edit" size={14} />
              {tr('common.edit', 'Edit')}
            </button>
          {/if}
        </div>
        <dl>
          {#each s.rows as [label, value] (label)}
            <dt>{label}</dt>
            <dd>{value || '—'}</dd>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
  {#if ownWifi}
    <aside class="join">
      <QrCode value={wifiQrPayload(ssid, wifiKey, wifiEnc)} size={168} label={tr('wizSummary.wiFiQrCode', 'Wi-Fi QR Code')} />
      <b>{ssid}</b>
      <p>{tr('wizSummary.scanToJoin', 'Scan with your phone to join, once the settings are saved.')}</p>
    </aside>
  {/if}
</div>
</div>
<p class="hint u-m-0-0-14">
  {tr('wizSummary.rollbackNote', 'After saving, you confirm that everything works. If the router can’t be reached, it goes back to its old settings by itself.')}
</p>
<div class="form-actions">
  <button class="btn" onclick={onBack}>{tr('common.back', '‹ Back')}</button>
  <button class="btn primary" onclick={onFinish} disabled={busy}>
    <Icon name="i-check" size={16} />
    {busy ? tr('common.applying', 'Applying…') : tr('wizSummary.saveApply', 'Save & Apply')}
  </button>
</div>

<style>
  /* The card's own width decides, not the window's: the menu takes a part of it. */
  .wiz-sum { container-type: inline-size; margin-bottom: 16px; }
  .cols { display: grid; gap: 24px; }
  .with-qr { grid-template-columns: minmax(0, 1fr) 232px; align-items: center; }
  .secs { min-width: 0; }
  /* Icon | label | value: one label column for all three sections, so every value starts on the same line. */
  section { display: grid; grid-template-columns: 34px minmax(0, 1fr); column-gap: 14px; row-gap: 10px; padding: 18px 0; border-top: 1px solid var(--line-soft); }
  section:first-child { padding-top: 0; border-top: 0; }
  .head { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .head h3 { margin: 0; white-space: nowrap; font-size: 16px; font-weight: 700; color: var(--ink); }
  .head .btn { margin-left: auto; min-width: 0; padding-inline: 16px; }
  dl { grid-column: 2; display: grid; grid-template-columns: 132px minmax(0, 1fr); gap: 7px 14px; margin: 0; font-size: 14px; line-height: 1.4; }
  dt { color: var(--muted); }
  dd { margin: 0; color: var(--ink); font-weight: 600; overflow-wrap: anywhere; }
  .join { display: grid; justify-items: center; gap: 6px; padding: 20px 16px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel-2); text-align: center; }
  .join b { margin-top: 8px; max-width: 100%; font-size: 16px; color: var(--ink); overflow-wrap: anywhere; }
  .join p { margin: 0; font-size: 13px; line-height: 1.45; color: var(--ink-dim); }
  @container (max-width: 620px) {
    .with-qr { grid-template-columns: minmax(0, 1fr); }
  }
  @container (max-width: 420px) {
    section { column-gap: 10px; }
    .head { gap: 8px; }
    dl { grid-column: 1 / -1; grid-template-columns: 116px minmax(0, 1fr); }
  }
</style>
