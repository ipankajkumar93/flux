<script lang="ts">
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';
  import WizStepRouter from '../components/setupWizard/WizStepRouter.svelte';
  import WizStepInternet from '../components/setupWizard/WizStepInternet.svelte';
  import WizStepWifi from '../components/setupWizard/WizStepWifi.svelte';
  import WizSummary from '../components/setupWizard/WizSummary.svelte';
  import { loadSystem, loadTimezones, normalizeTimezoneChoice, TIMEZONES, type TzEntry } from '../lib/system';
  import { loadWan, type WanCfg } from '../lib/wan';
  import { loadCountryList, loadWireless, bandEncOptions, type WifiRadio } from '../lib/wireless';
  import {
    bandScope,
    countryLabel,
    encForSelection,
    step1Problem,
    step2Problem,
    step3Problem,
    wizardHostProblem,
    wizardLuciRows
  } from '../lib/setupWizardView';
  import { finishWizardRun } from '../lib/setupWizardRun';
  import { toast } from '../lib/toast';

  let step = $state(1);
  let busy = $state(false);
  let hostname = $state('OpenWrt');
  let timezones = $state<TzEntry[]>(TIMEZONES);
  let zonename = $state('UTC');
  let timezone = $state('UTC');
  let countries = $state<{ code: string; name: string }[]>([]);
  let country = $state('');
  let newPass = $state('');
  let newPass2 = $state('');

  let wan = $state<WanCfg>({
    proto: 'dhcp',
    username: '',
    password: '',
    ipaddr: '',
    netmask: DEFAULT_NETMASK,
    gateway: '',
    peerdns: true,
    dns: '',
    device: '',
    vlanId: '',
    macaddr: '',
    mtu: ''
  });
  let radios = $state<WifiRadio[]>([]);
  let selectedRadioIds = $state<string[]>([]);
  let ssid = $state('MyHomeWiFi');
  let wifiEnc = $state('sae-mixed');
  let wifiKey = $state('');

  const selectedRadios = $derived(radios.filter((x) => selectedRadioIds.includes(x.id)));
  const selectedBandScope = $derived(bandScope(selectedRadios));
  const encOptions = $derived(bandEncOptions(selectedBandScope, wifiEnc));

  function setBandIds(ids: string[]) {
    selectedRadioIds = ids;
    wifiEnc = encForSelection(
      radios.filter((x) => ids.includes(x.id)),
      wifiEnc
    );
  }

  async function init() {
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
    } catch {
      /* defaults ok */
    }
  }
  $effect(() => {
    void init();
  });

  function advance(problem: string, next: number) {
    if (problem) {
      toast(problem, 'error');
      return;
    }
    step = next;
  }

  async function finishWizard() {
    const badHost = wizardHostProblem(hostname);
    if (badHost) {
      step = 1;
      toast(badHost, 'error');
      return;
    }
    busy = true;
    try {
      await finishWizardRun({
        hostname,
        zonename,
        timezone,
        wan: $state.snapshot(wan),
        radios: $state.snapshot(radios),
        selected: $state.snapshot(selectedRadios),
        ssid,
        wifiEnc,
        wifiKey,
        country,
        newPass
      });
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
  <button class:active={step === 1} onclick={() => (step = 1)}>1. Router &amp; Password</button>
  <button class:active={step === 2} onclick={() => (step = 2)}>2. Internet</button>
  <button class:active={step === 3} onclick={() => (step = 3)}>3. Wi-Fi</button>
  <button class:active={step === 4} onclick={() => (step = 4)}>4. Summary</button>
</div>

<div class="panel" style="max-width:720px">
  <div class="panel-b">
    {#if step === 1}
      <WizStepRouter
        bind:hostname
        bind:zonename
        bind:timezone
        {timezones}
        bind:country
        {countries}
        bind:newPass
        bind:newPass2
        onNext={() => advance(step1Problem(hostname, newPass, newPass2), 2)}
      />
    {:else if step === 2}
      <WizStepInternet bind:wan onBack={() => (step = 1)} onNext={() => advance(step2Problem(wan), 3)} />
    {:else if step === 3}
      <WizStepWifi
        {radios}
        {selectedRadioIds}
        {selectedRadios}
        scope={selectedBandScope}
        {encOptions}
        bind:ssid
        bind:wifiEnc
        bind:wifiKey
        {setBandIds}
        onBack={() => (step = 2)}
        onNext={() =>
          advance(step3Problem(radios.length, selectedRadios.length, ssid, wifiEnc, wifiKey, selectedBandScope), 4)}
      />
    {:else}
      <WizSummary
        {hostname}
        {zonename}
        countryText={countryLabel(countries, country)}
        proto={wan.proto}
        hasRadios={radios.length > 0}
        {selectedRadios}
        {ssid}
        {wifiKey}
        {wifiEnc}
        {busy}
        onBack={() => (step = 3)}
        onFinish={() => void finishWizard()}
      />
    {/if}
  </div>
</div>

<LuciMap maxWidth="720px" rows={wizardLuciRows(step)} />
