<script lang="ts">
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadSystem, stageSystem, setPassword, loadTimezones, normalizeTimezoneChoice, TIMEZONES, type TzEntry } from '../lib/system';
  import { loadWan, stageWan, type WanCfg } from '../lib/wan';
  import { loadCountryList, loadWireless, stageRadiosCountry, stagePrimarySsidAcrossRadios, bandEncOptions, keyProblem, type WifiRadio } from '../lib/wireless';
  import { syncAdoptedBeacons } from '../lib/meshSync';
  import { hostnameProblem, isIpv4, isNetmask, isSsidValid, passwordProblem } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { startRollbackConfirm } from '../lib/confirm';
  import { failText, toast } from '../lib/toast';
  import { go } from '../lib/stores';
  import { UbusError, uciApplyRollback, uciRevert } from '../lib/ubus';

  let step = 1;
  let busy = false;
  let hostname = 'OpenWrt';
  let timezones: TzEntry[] = TIMEZONES;
  let zonename = 'UTC';
  let timezone = 'UTC';
  let countries: { code: string; name: string }[] = [];
  let country = '';
  let newPass = '';
  let newPass2 = '';

  let wan: WanCfg = { proto: 'dhcp', username: '', password: '', ipaddr: '', netmask: DEFAULT_NETMASK, gateway: '', peerdns: true, dns: '', device: '', vlanId: '', macaddr: '', mtu: '' };
  let radios: WifiRadio[] = [];
  let selectedRadioIds: string[] = [];
  let ssid = 'MyHomeWiFi';
  let wifiEnc = 'sae-mixed';
  let wifiKey = '';

  $: selectedRadios = radios.filter((x) => selectedRadioIds.includes(x.id));
  $: allBandsSelected = radios.length > 0 && selectedRadios.length === radios.length;
  $: selectedBandScope = selectedRadios.length === 1 ? selectedRadios[0]!.band : '?'; // length === 1 checked
  $: encOptions = bandEncOptions(selectedBandScope, wifiEnc);
  $: has6GhzSelected = selectedRadios.some((x) => x.band === '6');

  function setBandIds(ids: string[]) {
    selectedRadioIds = ids;
    const nextSel = radios.filter((x) => ids.includes(x.id));
    if (nextSel.length === 1 && nextSel[0]!.band === '6' && wifiEnc !== 'sae' && wifiEnc !== 'owe') {
      wifiEnc = wifiEnc === 'none' ? 'owe' : 'sae';
    }
  }
  function toggleBandId(id: string) {
    const next = selectedRadioIds.includes(id)
      ? selectedRadioIds.filter((x) => x !== id)
      : radios.filter((r) => selectedRadioIds.includes(r.id) || r.id === id).map((r) => r.id);
    setBandIds(next);
  }

  onMount(async () => {
    try {
      const [sys, tzs, w, r] = await Promise.all([
        loadSystem().catch(() => null),
        loadTimezones().catch(() => TIMEZONES),
        loadWan().catch(() => null),
        loadWireless().catch(() => [] as WifiRadio[])
      ]);
      timezones = tzs;
      if (sys) {
        hostname = sys.hostname;
        const normTz = normalizeTimezoneChoice(tzs, sys);
        timezones = normTz.list;
        zonename = normTz.zonename;
        timezone = normTz.timezone;
      }
      if (w) wan = w;
      radios = r;
      selectedRadioIds = r.map((x) => x.id);
      country = r.find((x) => x.country)?.country || '';
      const countryDev = r[0]?.ssids?.[0]?.ifname || r[0]?.id || '';
      countries = await loadCountryList(countryDev).catch(() => []);
      if (r[0]?.ssid) ssid = r[0].ssid;
      if (r[0]?.key) wifiKey = r[0].key;
      if (r[0]?.encryption && r[0].encryption !== 'none') wifiEnc = r[0].encryption;
    } catch { /* defaults ok */ }
  });

  function onTz(e: Event) {
    const zn = (e.target as HTMLSelectElement).value;
    const tz = timezones.find((t) => t.zonename === zn) ?? TIMEZONES.find((t) => t.zonename === zn);
    if (tz) { zonename = tz.zonename; timezone = tz.timezone; }
  }

  function nextFromStep1() {
    const badHost = hostname.trim() ? hostnameProblem(hostname) : '';
    if (badHost) { toast(badHost, 'error'); return; }
    if (newPass) {
      const bad = passwordProblem(newPass, { maxLen: 128, label: 'Admin password' });
      if (bad) { toast(bad, 'error'); return; }
      if (newPass !== newPass2) { toast('Passwords do not match', 'error'); return; }
    }
    step = 2;
  }

  function nextFromStep2() {
    if (wan.proto === 'pppoe' && !wan.username.trim()) { toast('Enter PPPoE username', 'error'); return; }
    if (wan.proto === 'static' && (!isIpv4(wan.ipaddr) || !isNetmask(wan.netmask) || !isIpv4(wan.gateway))) {
      toast('Enter valid static IP, mask, and gateway', 'error'); return;
    }
    step = 3;
  }

  function nextFromStep3() {
    if (radios.length) {
      if (!selectedRadios.length) { toast('Choose at least one Wi-Fi band', 'error'); return; }
      if (!isSsidValid(ssid)) { toast('Wi-Fi name must be 1–32 bytes', 'error'); return; }
      const bad = keyProblem(wifiEnc, wifiKey, selectedBandScope);
      if (bad) { toast(bad, 'error'); return; }
    }
    step = 4;
  }

  function countryLabel(code: string): string {
    if (!code) return 'Driver default';
    const hit = countries.find((c) => c.code === code);
    return hit ? `${hit.code} — ${hit.name}` : code;
  }

  /**
   * Stages every step, then applies ONCE with rollback and asks for one Keep. Separate applies per
   * step cannot work: rpcd allows a single pending rollback, so the Wi-Fi apply was refused after the
   * WAN one. Re-running the wizard with unchanged settings is "nothing to change", not an error.
   */
  async function finishWizard() {
    const badHost = hostname.trim() ? hostnameProblem(hostname) : '';
    if (badHost) { step = 1; toast(badHost, 'error'); return; }
    busy = true;
    try {
      const sys = await loadSystem();
      try {
        await stageSystem({ ...sys, hostname: hostname.trim() || 'OpenWrt', zonename, timezone });
        await stageWan(wan);
        if (selectedRadios.length) await stagePrimarySsidAcrossRadios(selectedRadios, ssid.trim(), wifiEnc, wifiKey, country, radios);
        else if (radios.length) await stageRadiosCountry(radios, country);
      } catch (e) {
        await uciRevert().catch(() => {});
        throw e;
      }
      let applied = true;
      try {
        await uciApplyRollback();
      } catch (e) {
        if (!(e instanceof UbusError && e.code === 5)) throw e;
        applied = false;
      }
      // The password is not part of the rollback, so change it only once the rest went through.
      if (newPass) await setPassword(newPass);
      if (!applied) {
        toast(newPass ? 'Password changed. Everything else already matched your choices.' : 'Nothing to change: your router already has these settings.', 'info');
        go('map');
        return;
      }
      startRollbackConfirm('Setup Wizard settings', {
        onKeep: () => { toast('Router setup complete!'); void syncAdoptedBeacons().catch(() => {}); go('map'); },
        onRevert: () => toast('Settings reverted', 'warning')
      });
    } catch (e) {
      toast(failText('Could not finish setup', e), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Configure your router's essentials in 4 simple steps.</p>
  </div>
</div>

<div class="seg" style="margin-bottom:18px">
  <button class:active={step === 1} on:click={() => (step = 1)}>1. Router &amp; Password</button>
  <button class:active={step === 2} on:click={() => (step = 2)}>2. Internet</button>
  <button class:active={step === 3} on:click={() => (step = 3)}>3. Wi-Fi</button>
  <button class:active={step === 4} on:click={() => (step = 4)}>4. Summary</button>
</div>

<div class="panel" style="max-width:720px"><div class="panel-b">
  {#if step === 1}
    <div class="form-row"><div class="lbl">Hostname<small>Shown on your network and title bar (not the login username)</small></div><div class="ctl"><input type="text" bind:value={hostname} /></div></div>
    <div class="form-row"><div class="lbl">Time zone</div><div class="ctl"><select value={zonename} on:change={onTz}>{#each timezones as t}<option value={t.zonename}>{t.zonename}</option>{/each}</select></div></div>
    <div class="form-row">
      <div class="lbl">Country / region<small>Sets legal Wi-Fi channels and transmit power limits</small></div>
      <div class="ctl">
        <select bind:value={country}>
          <option value="">Driver default</option>
          {#each countries as c}<option value={c.code}>{c.code} — {c.name}</option>{/each}
        </select>
      </div>
    </div>
    <div class="form-row"><div class="lbl">New admin password<small>Leave blank to keep current password</small></div><div class="ctl"><PasswordInput bind:value={newPass} policy={true} maxLen={128} placeholder="Minimum 12 characters" style="width:min(300px,100%);min-width:0" /></div></div>
    <div class="form-row"><div class="lbl">Confirm password</div><div class="ctl"><PasswordInput bind:value={newPass2} style="width:min(300px,100%);min-width:0" /></div></div>
    <div class="form-actions"><button class="btn primary" on:click={nextFromStep1} disabled={Boolean(newPass && (Boolean(passwordProblem(newPass, { maxLen: 128, label: 'Admin password' })) || newPass !== newPass2))}>Next: Internet ›</button></div>
  {:else if step === 2}
    <div class="form-row"><div class="lbl">Internet connection type</div><div class="ctl">
      <select bind:value={wan.proto}><option value="dhcp">Automatic (DHCP)</option><option value="pppoe">PPPoE (ISP login)</option><option value="static">Static IP</option>{#if wan.proto && !['dhcp', 'pppoe', 'static'].includes(wan.proto)}<option value={wan.proto}>{wan.proto}</option>{/if}</select>
    </div></div>
    {#if wan.proto === 'pppoe'}
      <div class="form-row"><div class="lbl">PPPoE Username</div><div class="ctl"><input type="text" bind:value={wan.username} /></div></div>
      <div class="form-row"><div class="lbl">PPPoE Password</div><div class="ctl"><PasswordInput bind:value={wan.password} /></div></div>
    {:else if wan.proto === 'static'}
      <div class="form-row"><div class="lbl">IP address</div><div class="ctl"><input type="text" bind:value={wan.ipaddr} /></div></div>
      <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" bind:value={wan.netmask} /></div></div>
      <div class="form-row"><div class="lbl">Gateway</div><div class="ctl"><input type="text" bind:value={wan.gateway} /></div></div>
    {/if}
    <div class="form-actions">
      <button class="btn" on:click={() => (step = 1)}>‹ Back</button>
      <button class="btn primary" on:click={nextFromStep2}>Next: Wi-Fi ›</button>
    </div>
  {:else if step === 3}
    {#if !radios.length}
      <p class="hint">No Wi-Fi radios detected on this router.</p>
    {:else}
      {#if radios.length > 1}
        <div class="form-row">
          <div class="lbl">Wi-Fi bands<small>Broadcast on one band, any supported combination, or all combined</small></div>
          <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:8px">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn sm {allBandsSelected ? 'primary' : ''}" on:click={() => setBandIds(radios.map((x) => x.id))}>
                All combined ({radios.map((x) => x.bandLabel).join(' + ')})
              </button>
              {#each radios as rr}
                <button
                  type="button"
                  class="btn sm {selectedRadioIds.length === 1 && selectedRadioIds[0] === rr.id ? 'primary' : ''}"
                  on:click={() => setBandIds([rr.id])}
                >{rr.bandLabel} only</button>
              {/each}
            </div>
            {#if radios.length > 2}
              <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:13px">
                {#each radios as rr}
                  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                    <input type="checkbox" checked={selectedRadioIds.includes(rr.id)} on:change={() => toggleBandId(rr.id)} />
                    <span>{rr.bandLabel} ({rr.id})</span>
                  </label>
                {/each}
              </div>
            {/if}
            {#if !selectedRadios.length}<span class="hint" style="color:var(--crit)">Choose at least one band to continue.</span>{/if}
          </div>
        </div>
      {/if}
      <div class="form-row">
        <div class="lbl">Wi-Fi name (SSID)<small>{selectedRadios.length > 1 ? `Applied across ${selectedRadios.map((x) => x.bandLabel).join(' + ')} for seamless roaming` : `Broadcast on ${selectedRadios[0]?.bandLabel || radios[0]?.bandLabel || 'Wi-Fi'}`}</small></div>
        <div class="ctl"><input type="text" bind:value={ssid} /></div>
      </div>
      <div class="form-row">
        <div class="lbl">Security</div>
        <div class="ctl">
          <select bind:value={wifiEnc}>{#each encOptions as o}<option value={o.v}>{o.label}</option>{/each}</select>
          {#if has6GhzSelected && selectedRadios.length > 1 && wifiEnc !== 'sae' && wifiEnc !== 'owe' && wifiEnc !== 'none'}
            <span class="hint">6 GHz will use WPA3-SAE automatically.</span>
          {/if}
          {#if has6GhzSelected && selectedRadios.length > 1 && wifiEnc === 'none'}
            <span class="hint">6 GHz will use OWE (open network) automatically.</span>
          {/if}
        </div>
      </div>
      {#if wifiEnc !== 'none' && wifiEnc !== 'owe'}
        <div class="form-row"><div class="lbl">Wi-Fi password</div><div class="ctl"><PasswordInput bind:value={wifiKey} policy={true} placeholder="Minimum 12 characters" style="width:min(300px,100%);min-width:0" /></div></div>
      {/if}
    {/if}
    <div class="form-actions">
      <button class="btn" on:click={() => (step = 2)}>‹ Back</button>
      <button class="btn primary" on:click={nextFromStep3} disabled={radios.length > 0 && (!selectedRadios.length || !isSsidValid(ssid) || Boolean(keyProblem(wifiEnc, wifiKey, selectedBandScope)))}>Next: Review ›</button>
    </div>
  {:else}
    <div style="display:grid;gap:14px">
      <div class="ro-box" style="width:100%">
        <div class="ro-row"><span class="ro-tag">Hostname</span><span class="ro-val mono">{hostname}</span></div>
        <div class="ro-row"><span class="ro-tag">Time zone</span><span class="ro-val">{zonename}</span></div>
        <div class="ro-row"><span class="ro-tag">Country / region</span><span class="ro-val">{countryLabel(country)}</span></div>
        <div class="ro-row"><span class="ro-tag">Internet</span><span class="ro-val mono">{wan.proto.toUpperCase()}</span></div>
        {#if radios.length}
          <div class="ro-row"><span class="ro-tag">Wi-Fi bands</span><span class="ro-val">{selectedRadios.map((x) => x.bandLabel).join(' + ') || '—'}</span></div>
          <div class="ro-row"><span class="ro-tag">Wi-Fi name</span><span class="ro-val mono">{ssid}</span></div>
        {/if}
      </div>
      {#if radios.length}
        <div style="display:flex;justify-content:center;padding:8px 0">
          <QrCode value={wifiQrPayload(ssid, wifiKey, wifiEnc)} size={150} label="Wi-Fi QR Code" />
        </div>
      {/if}
      <div class="hint">Settings will apply with auto-rollback protection so you cannot lock yourself out.</div>
    </div>
    <div class="form-actions">
      <button class="btn" on:click={() => (step = 3)}>‹ Back</button>
      <button class="btn primary" on:click={finishWizard} disabled={busy}><Icon name="i-check" size={16} /> {busy ? 'Applying…' : 'Save & Apply'}</button>
    </div>
  {/if}
</div></div>

<LuciMap maxWidth="720px" rows={step === 1
  ? [
      { what: 'Router hostname & time zone', luci: 'System → System', config: '/etc/config/system' },
      { what: 'Router admin (root) password', luci: 'System → Administration → Router Password' }
    ]
  : step === 2
  ? [
      { what: 'WAN connection type (DHCP / PPPoE / Static IP)', luci: 'Network → Interfaces → wan → Edit', config: '/etc/config/network' }
    ]
  : step === 3
  ? [
      { what: 'Primary Wi-Fi name (SSID), security mode & password across all radios', luci: 'Network → Wireless → [Each Radio] → [SSID] → Edit', config: '/etc/config/wireless' }
    ]
  : [
      { what: 'Hostname & timezone', luci: 'System → System', config: '/etc/config/system' },
      { what: 'Admin password', luci: 'System → Administration' },
      { what: 'WAN connection', luci: 'Network → Interfaces → wan', config: '/etc/config/network' },
      { what: 'Wi-Fi SSID & security', luci: 'Network → Wireless', config: '/etc/config/wireless' }
    ]} />
