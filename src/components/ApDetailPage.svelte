<script lang="ts">
  import { onMount } from 'svelte';
  import Help from './Help.svelte';
  import Icon from './Icon.svelte';
  import LuciMap from './LuciMap.svelte';
  import Modal from './Modal.svelte';
  import PasswordInput from './PasswordInput.svelte';
  import { beaconAuthStates, signInBeacon, signOutBeacon, getBeaconClient, getBeaconAuthState } from '../lib/beaconSession';
  import { getBoard, getClients, getHardwareTelemetry, getLog, formatBytes, formatPortSpeed, formatUptime, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type BoardInfo, type Client, type HardwareTelemetry, type LogEntry } from '../lib/net';
  import { kickClient, wake } from '../lib/devices';
  import { loadWireless, loadCountryList, saveWireless, setRadioChannel, channelOptions, channelOptionLabel, supportedWifiModes, wifiModeFromHtmode, widthOptionsForMode, switchWifiMode, txpowerRangeHint, bandEncOptions, pwStrength, keyProblem, type WifiRadio } from '../lib/wireless';
  import { loadLan, saveLan, type LanCfg } from '../lib/lan';
  import { loadWan, reconnectWan, type WanCfg } from '../lib/wan';
  import { loadFirewall, saveDefaults, type FwDefaults, type FwZone } from '../lib/firewall';
  import { loadProtection, setFeature, type Feature } from '../lib/protection';
  import { loadVpn, setWgEnabled, setOvpnEnabled, type VpnState } from '../lib/vpn';
  import { listPackages, refreshPackageFeed, searchAvailablePackages, installPackage, removePackage, getFirmware, getFreeFlashKb, FEATURE_APPS, type FwInfo, type SoftwareList, type Pkg } from '../lib/software';
  import { checkForUpdate, applyUpdate, type UpdateCheck } from '../lib/update';
  import { loadSystem, reboot, saveSystem, setPassword, type SysCfg } from '../lib/system';
  import { configureBeaconTimeAndCountry, readRouterTimeState, type RouterTimeState } from '../lib/timeSync';
  import { readGatewayMainWifiProfile, syncSingleAdoptedBeacon, type ManagedBeacon } from '../lib/meshSync';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { getVolatileAuthCreds } from '../lib/ubus';
  import { isIpv4, isSsidValid, passwordProblem } from '../lib/validate';

  export let beacon: ManagedBeacon;
  export let gatewayIp = '';
  export let gatewayProfileRev = '';
  export let onClose: () => void;
  export let onRefreshBeacons: () => void = () => {};
  export let onOpenHealth: ((ip: string) => void) | null = null;
  export let onAuthSuccess: ((ip: string) => void) | null = null;

  type DetailTab = 'overview' | 'clients' | 'wifi' | 'network' | 'firewall' | 'vpn' | 'admin' | 'software' | 'diag';

  $: isMonitored = beacon.mode === 'monitor';
  $: authMap = $beaconAuthStates;
  $: auth = authMap[beacon.ip] || getBeaconAuthState(beacon.ip);
  $: isOutOfSync = Boolean(!isMonitored && gatewayProfileRev && beacon.profile_rev && beacon.profile_rev !== gatewayProfileRev);

  let tab: DetailTab = 'overview';
  let loginUser = 'root';
  let loginPass = '';
  let signingIn = false;
  let loginErr = '';

  let loadingOverview = false;
  let board: BoardInfo | null = null;
  let hw: HardwareTelemetry | null = null;
  let uptimeSec = 0;
  let cpuUsedPct: number | null = null;
  let memUsedPct = 0;

  let clients: Client[] = [];
  let loadingClients = false;

  let radios: WifiRadio[] = [];
  let radioOrigs: string[] = [];
  let countries: { code: string; name: string }[] = [];
  let selectedRadio = 0;
  let selectedSsid = 0;
  let loadingWifi = false;
  let savingWifi = false;

  let adminSys: SysCfg | null = null;
  let adminHostname = '';
  let adminOrigHostname = '';
  let adminPw1 = '';
  let adminPw2 = '';
  let loadingAdmin = false;
  let savingAdmin = false;
  let lastLoadedIp = '';

  let lanCfg: LanCfg | null = null;
  let wanCfg: WanCfg | null = null;
  let loadingNet = false;
  let savingNet = false;

  let fwDefaults: FwDefaults | null = null;
  let fwZones: FwZone[] = [];
  let protectionFeatures: Feature[] = [];
  let loadingFw = false;

  let vpnState: VpnState | null = null;
  let loadingVpn = false;

  let swFw: FwInfo | null = null;
  let swFreeKb: number | null = null;
  let swList: SoftwareList | null = null;
  let swLoading = false;
  let swSearch = '';
  let swSearchResults: Pkg[] = [];
  let swSearching = false;
  let swBusy = false;
  let swLog = '';
  let updCheck: UpdateCheck | null = null;
  let updCheckedAt: number | null = null;
  let updChecking = false;
  let updApplying = false;
  let updStepMsg = '';
  let confirmSelfUpdateModal = false;
  let removePkgTarget = '';

  $: swInstalledNames = new Set((swList?.packages ?? []).map((p) => p.name));
  $: swInstalledFeatureIds = new Set((swList?.packages ?? []).map((p) => p.notable?.id).filter((id): id is string => Boolean(id)));
  $: swFiltered = (swList?.packages ?? []).filter((p) => !swSearch || p.name.toLowerCase().includes(swSearch.toLowerCase()));
  $: swTarget = updCheck?.items.find((i) => i.name === 'flux') ?? updCheck?.items[0] ?? null;
  $: swHasUpdate = Boolean(updCheck && updCheck.items.length > 0 && swTarget);
  $: swInstalledVer = updCheck?.installed?.[0]?.version?.replace(/-r?\d+$/, '') || __APP_VERSION__;

  let logs: LogEntry[] = [];
  let timeState: RouterTimeState | null = null;
  let loadingDiag = false;
  let syncingWifi = false;
  let syncingClock = false;
  let rebootModal = false;
  let rebooting = false;
  let modeModal = false;
  let switchingMode = false;

  function client() {
    return getBeaconClient(beacon.ip);
  }

  function luciUrl(): string {
    const scheme = auth.scheme || 'http';
    return `${scheme}://${beacon.ip}/cgi-bin/luci`;
  }

  async function doLogin() {
    if (!loginUser.trim() || !loginPass) {
      loginErr = 'Enter username and password for this beacon.';
      return;
    }
    signingIn = true;
    loginErr = '';
    try {
      await signInBeacon(beacon.ip, loginUser.trim(), loginPass);
      loginPass = '';
      toast(`Connected to ${beacon.name || beacon.ip}`, 'success');
      onAuthSuccess?.(beacon.ip);
      await loadTabData(tab);
    } catch (e: any) {
      loginErr = e?.message || 'Sign-in failed — check password or reachability.';
    } finally {
      signingIn = false;
    }
  }

  async function doSignOut() {
    await signOutBeacon(beacon.ip);
    board = null;
    hw = null;
    clients = [];
    radios = [];
    toast(`Signed out of ${beacon.name || beacon.ip}`, 'info');
  }

  async function loadOverview() {
    loadingOverview = true;
    try {
      const c = client();
      const [b, h, sys] = await Promise.all([
        getBoard(c),
        getHardwareTelemetry(c),
        c.call<any>('system', 'info').catch(() => ({}))
      ]);
      board = b;
      hw = h;
      uptimeSec = Number(sys?.uptime ?? 0);
      const totMem = Number(sys?.memory?.total ?? 0);
      const availMem = Number(sys?.memory?.available ?? sys?.memory?.free ?? 0);
      memUsedPct = totMem > 0 ? Math.round(((totMem - availMem) / totMem) * 100) : 0;
      const loadArr = Array.isArray(sys?.load) ? sys.load : [];
      cpuUsedPct = loadArr.length ? Math.min(100, Math.round((Number(loadArr[0]) / 65536) * 25)) : null;
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon status', 'error');
    } finally {
      loadingOverview = false;
    }
  }

  async function loadClientsList() {
    loadingClients = true;
    try {
      clients = await getClients(client());
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon clients', 'error');
    } finally {
      loadingClients = false;
    }
  }

  async function loadWifiTab() {
    loadingWifi = true;
    try {
      const c = client();
      const loaded = await loadWireless(c);
      radios = loaded;
      radioOrigs = loaded.map((r) => JSON.stringify(r));
      selectedRadio = Math.min(selectedRadio, Math.max(0, loaded.length - 1));
      selectedSsid = 0;
      if (loaded[0]?.id) {
        countries = await loadCountryList(loaded[0].id, c).catch(() => []);
      }
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon Wi-Fi', 'error');
    } finally {
      loadingWifi = false;
    }
  }

  async function loadAdminTab() {
    loadingAdmin = true;
    try {
      adminSys = await loadSystem(client());
      adminHostname = adminSys.hostname || beacon.name || 'OpenWrt';
      adminOrigHostname = adminHostname;
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon system settings', 'error');
    } finally {
      loadingAdmin = false;
    }
  }

  async function saveAdminHostname() {
    if (!adminSys || $session.readOnly || savingAdmin) return;
    const h = adminHostname.trim();
    if (!h || h.length > 63 || !/^[a-zA-Z0-9-]+$/.test(h)) {
      toast('Hostname must be 1–63 letters, digits, or hyphens.', 'error');
      return;
    }
    savingAdmin = true;
    try {
      await saveSystem({ ...adminSys, hostname: h }, client());
      adminSys.hostname = h;
      adminOrigHostname = h;
      beacon.name = h;
      toast(`Renamed beacon to ${h}`, 'success');
      onRefreshBeacons();
    } catch (e: any) {
      toast(e?.message || 'Could not update hostname', 'error');
    } finally {
      savingAdmin = false;
    }
  }

  async function saveAdminPassword(syncWithGateway = false) {
    if ($session.readOnly || savingAdmin) return;
    const gwCreds = syncWithGateway ? getVolatileAuthCreds() : null;
    const targetPw = syncWithGateway ? (gwCreds?.password || '') : adminPw1;
    if (syncWithGateway) {
      if (!targetPw) {
        toast('Gateway password is no longer in browser memory — enter a password manually.', 'info');
        return;
      }
    } else {
      const bad = passwordProblem(targetPw, { maxLen: 128, label: 'Beacon password' });
      if (bad) { toast(bad, 'error'); return; }
      if (adminPw1 !== adminPw2) { toast('Passwords do not match', 'error'); return; }
    }
    savingAdmin = true;
    try {
      await setPassword(targetPw, client());
      adminPw1 = '';
      adminPw2 = '';
      // Refresh in-memory session immediately with the new password
      await signInBeacon(beacon.ip, loginUser.trim() || 'root', targetPw).catch(() => {});
      toast(syncWithGateway ? `Synced login password with Gateway on ${beacon.name || beacon.ip}` : `Login password updated on ${beacon.name || beacon.ip}`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not change beacon password', 'error');
    } finally {
      savingAdmin = false;
    }
  }

  async function loadNetworkTab() {
    loadingNet = true;
    try {
      const c = client();
      const [l, w] = await Promise.all([loadLan(c).catch(() => null), loadWan(c).catch(() => null)]);
      lanCfg = l;
      wanCfg = w;
    } finally {
      loadingNet = false;
    }
  }

  async function loadFirewallTab() {
    loadingFw = true;
    try {
      const c = client();
      const [fw, prot] = await Promise.all([loadFirewall(c).catch(() => null), loadProtection(c).catch(() => [])]);
      fwDefaults = fw?.defaults ?? null;
      fwZones = fw?.zones ?? [];
      protectionFeatures = prot;
    } finally {
      loadingFw = false;
    }
  }

  async function loadVpnTab() {
    loadingVpn = true;
    try {
      vpnState = await loadVpn(client());
    } catch {
      vpnState = null;
    } finally {
      loadingVpn = false;
    }
  }

  async function loadSoftwareTab() {
    swLoading = true;
    try {
      const c = client();
      const [fw, list, free, upd] = await Promise.all([
        getFirmware(c).catch(() => null),
        listPackages(c).catch(() => null),
        getFreeFlashKb(c).catch(() => null),
        checkForUpdate(c).catch(() => null)
      ]);
      swFw = fw;
      swList = list;
      swFreeKb = free;
      updCheck = upd;
      if (upd) updCheckedAt = Date.now();
    } finally {
      swLoading = false;
    }
  }

  async function doBeaconCheckUpdate() {
    if (updChecking) return;
    updChecking = true;
    try {
      updCheck = await checkForUpdate(client());
      updCheckedAt = Date.now();
    } catch (e: any) {
      toast(e?.message || 'Could not check updates on beacon', 'error');
    } finally {
      updChecking = false;
    }
  }

  async function doFeedUpdate() {
    if (!swList?.pm || swBusy) return;
    swBusy = true;
    swLog = `Running ${swList.pm} update…`;
    try {
      const r = await refreshPackageFeed(swList.pm, client());
      swLog = r.log || (r.ok ? 'Package feed updated.' : 'Feed update failed.');
      toast(r.ok ? 'Package list refreshed' : 'Could not refresh package list', r.ok ? 'success' : 'error');
    } finally {
      swBusy = false;
    }
  }

  async function loadDiagTab() {
    loadingDiag = true;
    try {
      const c = client();
      const [lg, tm] = await Promise.all([
        getLog(120, c).catch(() => [] as LogEntry[]),
        readRouterTimeState((obj, meth, p, opts) => c.call(obj, meth, p, opts)).catch(() => null)
      ]);
      logs = lg;
      timeState = tm;
    } finally {
      loadingDiag = false;
    }
  }

  async function loadTabData(t: DetailTab) {
    if (!auth.authenticated) return;
    if (t === 'overview') await loadOverview();
    else if (t === 'clients') await loadClientsList();
    else if (t === 'wifi') await loadWifiTab();
    else if (t === 'network') await loadNetworkTab();
    else if (t === 'firewall') await loadFirewallTab();
    else if (t === 'vpn') await loadVpnTab();
    else if (t === 'admin') await loadAdminTab();
    else if (t === 'software') await loadSoftwareTab();
    else if (t === 'diag') await loadDiagTab();
  }

  $: if (beacon.ip && beacon.ip !== lastLoadedIp) {
    lastLoadedIp = beacon.ip;
    loginErr = '';
    if (isMonitored === false && (tab === 'network' || tab === 'firewall' || tab === 'vpn')) {
      tab = 'overview';
    }
    if (auth.authenticated) void loadTabData(tab);
    else {
      board = null;
      hw = null;
      clients = [];
      radios = [];
      adminSys = null;
    }
  }

  function selectTab(next: DetailTab) {
    tab = next;
    if (auth.authenticated) void loadTabData(next);
  }

  onMount(() => {
    if (auth.authenticated) void loadTabData(tab);
  });

  async function doSyncWifi() {
    if ($session.readOnly || isMonitored || syncingWifi) return;
    if (!auth.authenticated) {
      toast('Sign in to this beacon first to sync Wi-Fi.', 'info');
      return;
    }
    syncingWifi = true;
    try {
      const res = await syncSingleAdoptedBeacon(beacon.ip);
      if (!res.ok) {
        toast(res.error || 'Wi-Fi sync failed', 'error');
        return;
      }
      beacon.profile_rev = res.profileRev || gatewayProfileRev;
      toast(`Synced Gateway Wi-Fi to ${beacon.name || beacon.ip}`, 'success');
      onRefreshBeacons();
      if (tab === 'wifi') await loadWifiTab();
    } finally {
      syncingWifi = false;
    }
  }

  async function doSyncClockAndCountry() {
    if ($session.readOnly || syncingClock) return;
    syncingClock = true;
    try {
      const gw = await readGatewayMainWifiProfile().catch(() => null);
      const sysGw = await loadLan().catch(() => null);
      const gwIp = gatewayIp || sysGw?.ipaddr || '';
      await configureBeaconTimeAndCountry(
        {
          gatewayIp: gwIp,
          country: gw?.country,
          applyTimezone: false,
          applyCountry: Boolean(gw?.country)
        },
        client()
      );
      toast('Clock & Wi-Fi country synced with Gateway.', 'success');
      await loadDiagTab();
    } catch (e: any) {
      toast(e?.message || 'Could not sync beacon clock', 'error');
    } finally {
      syncingClock = false;
    }
  }

  async function saveRadioTuning(r: WifiRadio, idx: number) {
    if ($session.readOnly || savingWifi) return;
    savingWifi = true;
    try {
      const orig = radioOrigs[idx] ? (JSON.parse(radioOrigs[idx]) as WifiRadio) : undefined;
      if (!isMonitored) {
        await setRadioChannel(r.id, r.channel, client());
        await saveWireless(r, orig, client());
      } else {
        for (const s of r.ssids) {
          if (!isSsidValid(s.ssid)) { toast('SSID must be 1–32 bytes', 'error'); savingWifi = false; return; }
          const bad = keyProblem(s.encryption, s.key, r.band, false);
          if (bad) { toast(bad, 'error'); savingWifi = false; return; }
        }
        await saveWireless(r, orig, client());
      }
      startRollbackConfirm(`Wi-Fi changes on ${beacon.name || beacon.ip}`, {
        client: client(),
        onKeep: () => { void loadWifiTab(); },
        onRevert: () => { void loadWifiTab(); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not save beacon Wi-Fi settings', 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function saveBeaconLan() {
    if (!lanCfg || $session.readOnly || savingNet) return;
    if (!isIpv4(lanCfg.ipaddr)) { toast('Enter a valid IPv4 address', 'error'); return; }
    savingNet = true;
    try {
      await saveLan(lanCfg, client());
      startRollbackConfirm(`LAN IP update on ${beacon.name || beacon.ip}`, {
        client: client(),
        onKeep: () => { void loadNetworkTab(); },
        onRevert: () => { void loadNetworkTab(); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not save beacon LAN settings', 'error');
    } finally {
      savingNet = false;
    }
  }

  async function doBeaconSelfUpdate() {
    if ($session.readOnly || updApplying) return;
    confirmSelfUpdateModal = false;
    updApplying = true;
    updStepMsg = 'Checking for latest update…';
    try {
      const fresh = await checkForUpdate(client());
      updCheck = fresh;
      updCheckedAt = Date.now();
      if (!fresh.items.length) {
        toast(`${beacon.name || beacon.ip} is already up to date.`, 'info');
        return;
      }
      await applyUpdate(fresh, (s) => { updStepMsg = s; }, client());
      toast(`Updated Flux on ${beacon.name || beacon.ip}`, 'success');
      await loadSoftwareTab();
    } catch (e: any) {
      toast(e?.message || 'Beacon update failed', 'error');
    } finally {
      updApplying = false;
    }
  }

  async function doSearchPkg() {
    const pm = swList?.pm || 'apk';
    if (!swSearch.trim() || swSearching) return;
    swSearching = true;
    try {
      swSearchResults = await searchAvailablePackages(pm, swSearch.trim(), client());
    } finally {
      swSearching = false;
    }
  }

  async function doInstallPkg(pkgName: string) {
    const pm = swList?.pm || 'apk';
    if ($session.readOnly || swBusy) return;
    if (swFreeKb !== null && swFreeKb < 256) {
      toast(`Very low flash space (${swFreeKb} KB free) — installation skipped`, 'error');
      return;
    }
    swBusy = true;
    swLog = `Installing ${pkgName}…`;
    try {
      const r = await installPackage(pm, pkgName, client());
      swLog = r.log || (r.ok ? `${pkgName} installed.` : `Failed to install ${pkgName}.`);
      toast(r.ok ? `Installed ${pkgName} on ${beacon.name || beacon.ip}` : 'Install failed', r.ok ? 'success' : 'error');
      if (r.ok) await loadSoftwareTab();
    } finally {
      swBusy = false;
    }
  }

  async function doRemovePkg(pkgName: string) {
    const pm = swList?.pm || 'apk';
    if ($session.readOnly || swBusy || !pkgName) return;
    removePkgTarget = '';
    swBusy = true;
    swLog = `Removing ${pkgName}…`;
    try {
      const r = await removePackage(pm, pkgName, client());
      swLog = r.log || (r.ok ? `${pkgName} removed.` : `Failed to remove ${pkgName}.`);
      toast(r.ok ? `Removed ${pkgName}` : 'Remove failed', r.ok ? 'info' : 'error');
      if (r.ok) await loadSoftwareTab();
    } finally {
      swBusy = false;
    }
  }

  async function doRebootBeacon() {
    if ($session.readOnly || rebooting) return;
    rebooting = true;
    try {
      await reboot('Reboot triggered from Gateway Beacons UI', client());
      rebootModal = false;
      toast(`${beacon.name || beacon.ip} is rebooting (~60s).`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Reboot failed', 'error');
    } finally {
      rebooting = false;
    }
  }

  async function doToggleBeaconMode() {
    if ($session.readOnly || switchingMode) return;
    switchingMode = true;
    try {
      const nextMode = isMonitored ? 'adopt' : 'monitor';
      await client().call('uci', 'set', { config: 'flux', section: 'mesh', values: { mode: nextMode } });
      await client().call('uci', 'commit', { config: 'flux' });
      beacon.mode = nextMode;
      if (nextMode === 'adopt') {
        await doSyncWifi();
      }
      modeModal = false;
      onRefreshBeacons();
      toast(`Switched ${beacon.name || beacon.ip} to ${nextMode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}.`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not change beacon mode', 'error');
    } finally {
      switchingMode = false;
    }
  }

  async function doKick(c: Client) {
    if (!c.ifname || $session.readOnly) return;
    try {
      await kickClient(c.ifname, c.mac, client());
      toast(`Disconnected ${c.name || c.mac}`, 'info');
      await loadClientsList();
    } catch (e: any) {
      toast(e?.message || 'Could not kick client', 'error');
    }
  }

  async function doWake(c: Client) {
    try {
      await wake(c.mac, 'br-lan', client());
      toast(`Sent Wake-on-LAN packet to ${c.name || c.mac}`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Wake-on-LAN failed', 'error');
    }
  }

  async function toggleFwOffload() {
    if (!fwDefaults || $session.readOnly) return;
    try {
      await saveDefaults({ ...fwDefaults, flowOffload: !fwDefaults.flowOffload }, client());
      await loadFirewallTab();
      toast('Firewall defaults updated', 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not update firewall defaults', 'error');
    }
  }

  async function toggleProtFeature(f: Feature) {
    if ($session.readOnly) return;
    try {
      await setFeature(f, !f.enabled, client());
      await loadFirewallTab();
      toast(`${f.label} ${!f.enabled ? 'enabled' : 'disabled'}`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not update protection setting', 'error');
    }
  }
</script>

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h" style="flex-wrap:wrap;gap:12px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0">
      <button class="btn sm" type="button" style="min-width:auto;height:32px;padding:0 12px" on:click={onClose}>← Beacons</button>
      <span class="hcard-ic tone-good" style="width:34px;height:34px;border-radius:9px" aria-hidden="true">
        <Icon name="d-router" size={17} />
      </span>
      <div style="min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 style="margin:0;font-size:16px">{beacon.name || beacon.ip}</h2>
          <span class="statechip {isMonitored ? 'st-sched' : 'st-ok'}">{isMonitored ? 'Monitored AP' : 'Adopted AP'}</span>
          <span class="chip" style="margin:0">{beacon.backhaul === 'wireless' ? (beacon.signal != null && beacon.signal !== '' ? `Wireless (${beacon.signal} dBm)` : 'Wireless backhaul') : 'Wired backhaul'}</span>
          {#if isOutOfSync}
            <span class="statechip st-paused">Out of sync</span>
          {/if}
        </div>
        <div class="mono hint" style="font-size:12px">{beacon.ip}{auth.authenticated ? ` · signed in (${auth.scheme || 'https'})` : ''}</div>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto">
      {#if !isMonitored}
        <button
          class="btn sm {isOutOfSync ? 'primary' : ''}"
          type="button"
          style="min-width:auto;height:32px;padding:0 12px"
          disabled={syncingWifi || $session.readOnly || !auth.authenticated}
          title="Push Gateway Wi-Fi name, password and security settings to this Adopted AP"
          on:click={doSyncWifi}
        >{syncingWifi ? 'Syncing…' : 'Sync WiFi'}</button>
      {/if}
      <button
        class="btn sm warn"
        type="button"
        style="min-width:auto;height:32px;padding:0 12px"
        disabled={$session.readOnly || !auth.authenticated}
        on:click={() => (rebootModal = true)}
      >Reboot</button>
      <a
        class="btn sm"
        href={luciUrl()}
        target="_blank"
        rel="noopener noreferrer"
        style="min-width:auto;height:32px;padding:0 12px;text-decoration:none;display:inline-flex;align-items:center"
      >Open LuCI ↗</a>
      {#if auth.authenticated}
        <button class="btn sm danger" type="button" style="min-width:auto;height:32px;padding:0 12px" on:click={doSignOut}>Disconnect</button>
      {/if}
    </div>
  </div>

  {#if !auth.authenticated}
    <div class="panel-b" style="max-width:480px;margin:8px auto">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <span class="hcard-ic" style="width:32px;height:32px;border-radius:9px" aria-hidden="true"><Icon name="i-lock" size={16} /></span>
        <h3 style="margin:0;font-size:15.5px">Sign in to {beacon.name || beacon.ip}</h3>
      </div>
      <p class="hint" style="margin:0 0 18px;line-height:1.5">
        Enter this router's OpenWrt credentials to inspect live stats, manage packages, sync Wi-Fi, or reboot it through the Gateway.
        Credentials stay strictly in browser memory.
      </p>
      <form on:submit|preventDefault={doLogin} style="display:grid;gap:14px">
        <div style="display:grid;gap:6px">
          <label for="ap-user" style="font-size:13px;font-weight:600;color:var(--ink-dim)">Username</label>
          <input id="ap-user" type="text" bind:value={loginUser} autocomplete="username" style="width:100%" />
        </div>
        <div style="display:grid;gap:6px">
          <label for="ap-pass" style="font-size:13px;font-weight:600;color:var(--ink-dim)">Password</label>
          <PasswordInput
            id="ap-pass"
            bind:value={loginPass}
            placeholder="Enter router password"
            style="width:100%"
            autocomplete="current-password"
          />
        </div>
        {#if loginErr}<p style="color:var(--crit);font-size:13px;margin:0">{loginErr}</p>{/if}
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:4px">
          <button class="btn" type="button" on:click={onClose}>Cancel</button>
          <button class="btn primary" type="submit" disabled={signingIn} style="min-width:120px;justify-content:center">
            {signingIn ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </div>
  {:else}
    <div class="panel-b" style="padding-top:12px">
      <div class="seg ap-tabs" role="tablist" aria-label="Beacon management tabs" style="margin-bottom:16px">
        <button class:active={tab === 'overview'} type="button" on:click={() => selectTab('overview')}>Overview</button>
        <button class:active={tab === 'clients'} type="button" on:click={() => selectTab('clients')}>Clients</button>
        <button class:active={tab === 'wifi'} type="button" on:click={() => selectTab('wifi')}>
          {isMonitored ? 'Wi-Fi' : 'Radio Tuning'}
        </button>
        {#if isMonitored}
          <button class:active={tab === 'network'} type="button" on:click={() => selectTab('network')}>LAN &amp; WAN</button>
          <button class:active={tab === 'firewall'} type="button" on:click={() => selectTab('firewall')}>Firewall</button>
          <button class:active={tab === 'vpn'} type="button" on:click={() => selectTab('vpn')}>VPN</button>
        {/if}
        <button class:active={tab === 'software'} type="button" on:click={() => selectTab('software')}>Software</button>
        <button class:active={tab === 'admin'} type="button" on:click={() => selectTab('admin')}>Admin</button>
        <button class:active={tab === 'diag'} type="button" on:click={() => selectTab('diag')}>Logs &amp; Clock</button>
      </div>

      {#if tab === 'overview'}
        {#if loadingOverview}
          <div class="skel" style="height:120px"></div>
        {:else}
          <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(145px,1fr));margin-bottom:16px">
            <div class="tile"><div class="k">Model</div><div class="v" style="font-size:14px">{board?.model || '—'}</div></div>
            <div class="tile"><div class="k">Firmware</div><div class="v" style="font-size:13px">{board?.firmware || '—'}</div></div>
            <div class="tile"><div class="k">Uptime</div><div class="v" style="font-size:15px">{formatUptime(uptimeSec)}</div></div>
            <div class="tile"><div class="k">CPU / RAM</div><div class="v" style="font-size:15px">{cpuUsedPct ?? '—'}% / {memUsedPct}%</div></div>
          </div>

          {#if hw?.ports?.length}
            <h3 style="margin:0 0 8px;font-size:14px">Physical Ports</h3>
            <div class="mcard-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:10px;margin-bottom:16px">
              {#each hw.ports as p}
                <div class="mcard" style="padding:10px 12px">
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <b class="mono">{p.name}</b>
                    <span class="statechip {p.up ? 'st-ok' : 'st-sched'}">{p.up ? (formatPortSpeed(p.speedMbps) || 'Connected') : 'Disconnected'}</span>
                  </div>
                  {#if p.up}
                    <div class="hint mono" style="font-size:11.5px;margin-top:4px">
                      ↓ {formatBytes(p.rxBytes)} · ↑ {formatBytes(p.txBytes)}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          <div class="form-row" style="border:0;padding-top:6px">
            <div class="lbl">
              Beacon mode
              <small>{isMonitored ? 'Monitored AP manages its own Wi-Fi and DHCP/router settings.' : 'Adopted AP follows Gateway Wi-Fi and stays in Wired AP bridge mode.'}</small>
            </div>
            <div class="ctl" style="gap:8px;flex-wrap:wrap">
              <button class="btn sm" type="button" disabled={$session.readOnly} on:click={() => (modeModal = true)}>
                {isMonitored ? 'Upgrade to Adopted AP' : 'Switch to Monitored AP'}
              </button>
              {#if onOpenHealth}
                <button class="btn sm ghost" type="button" on:click={() => onOpenHealth?.(beacon.ip)}>Inspect Config Health</button>
              {/if}
            </div>
          </div>
        {/if}

      {:else if tab === 'clients'}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap">
          <h3 style="margin:0;font-size:14.5px;display:inline-flex;align-items:center;gap:8px">
            Connected Clients
            <span class="cnt-pill">{clients.length}</span>
          </h3>
          <button class="btn sm" type="button" disabled={loadingClients} on:click={loadClientsList}>
            <Icon name="i-refresh" size={14} /> {loadingClients ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {#if loadingClients}
          <div class="skel" style="height:100px"></div>
        {:else if !clients.length}
          <p class="hint">No active clients currently associated with this beacon.</p>
        {:else}
          <div style="overflow-x:auto">
            <table class="clients">
              <thead><tr><th>Device</th><th>IP / MAC</th><th>Connection</th><th style="text-align:right">Actions</th></tr></thead>
              <tbody>
                {#each clients as c}
                  <tr>
                    <td><b>{c.name || c.mac}</b></td>
                    <td class="mono" style="font-size:12px">{c.ip || '—'} · {c.mac}</td>
                    <td>{c.band === 'wired' ? 'Wired' : `${c.band} GHz`}{c.signalDbm ? ` (${c.signalDbm} dBm)` : ''}</td>
                    <td style="text-align:right">
                      <div style="display:inline-flex;gap:6px">
                        <button class="btn sm ghost" type="button" on:click={() => doWake(c)}>Wake</button>
                        {#if c.ifname}
                          <button class="btn sm danger" type="button" disabled={$session.readOnly} on:click={() => doKick(c)}>Kick</button>
                        {/if}
                      </div>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}

      {:else if tab === 'wifi'}
        {#if !isMonitored}
          <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:8px">
            <span>Main LAN Wi-Fi SSIDs and passwords are synced from the Gateway. Tune channel, width, and TX power per radio below.</span>
            <button class="btn sm primary" type="button" disabled={syncingWifi || $session.readOnly} on:click={doSyncWifi}>
              {syncingWifi ? 'Syncing…' : 'Sync WiFi from Gateway'}
            </button>
          </div>
        {/if}
        {#if loadingWifi}
          <div class="skel" style="height:140px"></div>
        {:else if !radios.length}
          <p class="hint">No wireless radios reported by this beacon.</p>
        {:else}
          <div class="seg" role="tablist" aria-label="Wireless bands" style="margin-bottom:16px">
            {#each radios as rr, idx}
              <button type="button" class:active={selectedRadio === idx} on:click={() => { selectedRadio = idx; selectedSsid = 0; }}>{rr.bandLabel}</button>
            {/each}
          </div>
          {@const rr = radios[selectedRadio]}
          {@const rMode = wifiModeFromHtmode(rr.htmode)}
          <div class="panel" style="box-shadow:none">
            <div class="panel-h" style="flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:10px">
                <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true"><Icon name="i-wifi" size={17} /></span>
                <h2>{rr.bandLabel} — Wireless Settings <span class="cnt-pill">{rr.ssids.length}</span></h2>
              </div>
              <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
                <span class="statechip {rr.disabled ? 'st-paused' : 'st-ok'}">{rr.disabled ? 'Radio Off' : 'Radio On'}</span>
                <span class="sub mono">{rr.id}</span>
                <label class="toggle" aria-label="Enable {rr.bandLabel} radio">
                  <input type="checkbox" checked={!rr.disabled} disabled={$session.readOnly} on:change={(e) => { radios[selectedRadio].disabled = !e.currentTarget.checked; radios = radios; }} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
            <div class="panel-b">
              <div class="form-row">
                <div class="lbl">Operating frequency<Help text="Mode, channel (frequency), and channel width. Auto picks the clearest legal channel." /></div>
                <div class="ctl" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;width:100%">
                  <label style="display:grid;gap:4px">
                    <span class="hint">Mode</span>
                    <select
                      id="ap-wifi-mode"
                      value={rMode}
                      disabled={$session.readOnly}
                      on:change={(e) => {
                        rr.htmode = switchWifiMode(rr.htmode, e.currentTarget.value as any, rr.band, rr.supportedHtmodes);
                        radios = radios;
                      }}
                    >
                      {#each supportedWifiModes(rr.supportedHwmodes, rr.supportedHtmodes, rr.band, rr.htmode) as m}<option value={m}>{m}</option>{/each}
                    </select>
                  </label>
                  <label style="display:grid;gap:4px">
                    <span class="hint">Channel</span>
                    <select id="ap-wifi-ch" bind:value={rr.channel} disabled={$session.readOnly}>
                      {#each channelOptions(rr.band, rr.channel, rr.legalChannels) as ch}<option value={ch.channel}>{channelOptionLabel(ch)}</option>{/each}
                    </select>
                  </label>
                  <label style="display:grid;gap:4px">
                    <span class="hint">Width</span>
                    <select aria-label="Channel width" bind:value={rr.htmode} disabled={$session.readOnly}>
                      {#each widthOptionsForMode(rMode, rr.band, rr.supportedHtmodes, rr.htmode) as w}<option value={w.value}>{w.label}</option>{/each}
                    </select>
                  </label>
                </div>
              </div>

              {#if isMonitored && rr.ssids.length}
                {@const ss = rr.ssids[selectedSsid]}
                <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line-soft)">
                  {#if rr.ssids.length > 1}
                    <div class="seg" role="tablist" aria-label="Wi-Fi networks (SSIDs)" style="margin:0 0 14px">
                      {#each rr.ssids as ssItem, sIdx}
                        <button type="button" class:active={selectedSsid === sIdx} on:click={() => (selectedSsid = sIdx)}>{ssItem.ssid || `Network ${sIdx + 1}`}</button>
                      {/each}
                    </div>
                  {/if}
                  {#if ss}
                    {@const st = pwStrength(ss.key)}
                    <div class="form-row">
                      <label class="lbl" for="ap-ssid">Network name (SSID)<Help text="The Wi-Fi name devices see when scanning (1–32 bytes)." /></label>
                      <div class="ctl"><input id="ap-ssid" type="text" bind:value={ss.ssid} style="width:min(320px,100%);min-width:0" disabled={$session.readOnly} /></div>
                    </div>
                    <div class="form-row">
                      <label class="lbl" for="ap-enc">Security</label>
                      <div class="ctl">
                        <select id="ap-enc" bind:value={ss.encryption} disabled={$session.readOnly}>
                          {#each bandEncOptions(rr.band, ss.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
                        </select>
                      </div>
                    </div>
                    {#if ss.encryption !== 'none' && ss.encryption !== 'owe'}
                      <div class="form-row">
                        <div class="lbl">
                          Password
                          {#if ss.key}<span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span>{/if}
                        </div>
                        <div class="ctl"><PasswordInput id="ap-key" bind:value={ss.key} policy={true} style="width:min(320px,100%);min-width:0" disabled={$session.readOnly} /></div>
                      </div>
                    {/if}
                    <div class="form-row">
                      <div class="lbl">Client privacy</div>
                      <div class="ctl" style="display:flex;gap:16px;flex-wrap:wrap">
                        <label class="followlbl"><input type="checkbox" bind:checked={ss.isolate} disabled={$session.readOnly} /> Client isolation</label>
                        <label class="followlbl"><input type="checkbox" bind:checked={ss.hidden} disabled={$session.readOnly} /> Hide SSID</label>
                      </div>
                    </div>
                  {/if}
                </div>
              {:else if rr.ssids.length}
                <div class="form-row">
                  <div class="lbl">Synced Wi-Fi Networks<small>Managed by Gateway</small></div>
                  <div class="ctl" style="width:100%">
                    <div class="ro-box" style="width:100%">
                      {#each rr.ssids as x}
                        <div class="ro-row">
                          <span class="ro-tag">{x.ssid || 'SSID'}</span>
                          <span class="ro-val mono">{x.encryption}{x.disabled ? ' · off' : ''}</span>
                        </div>
                      {/each}
                    </div>
                  </div>
                </div>
              {/if}

              <details class="adv" style="margin-top:10px">
                <summary>Advanced radio settings</summary>
                <div class="advb">
                  <div class="form-row">
                    <div class="lbl">Country / region</div>
                    <div class="ctl">
                      <select bind:value={radios[selectedRadio].country} disabled={$session.readOnly}>
                        <option value="">Driver default</option>
                        {#each countries as c}<option value={c.code}>{c.code} — {c.name}</option>{/each}
                      </select>
                    </div>
                  </div>
                  <div class="form-row" style="border:0">
                    <label class="lbl" for="ap-wifi-tx">Transmit power (dBm)<small>{txpowerRangeHint(rr)}</small></label>
                    <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
                      {#if rr.txpowerOptions?.length}
                        <select id="ap-wifi-tx" bind:value={radios[selectedRadio].txpower} disabled={$session.readOnly}>
                          <option value="">Driver default (auto / max)</option>
                          {#each rr.txpowerOptions as tp}
                            <option value={String(tp.dbm)}>{tp.dbm} dBm ({tp.mw} mW){tp.active ? ' · active' : ''}</option>
                          {/each}
                          {#if rr.txpower && !rr.txpowerOptions.some((o) => String(o.dbm) === rr.txpower)}
                            <option value={rr.txpower}>{rr.txpower} dBm (saved)</option>
                          {/if}
                        </select>
                      {:else}
                        <input id="ap-wifi-tx" type="text" class="mono" bind:value={radios[selectedRadio].txpower} placeholder="Auto" style="width:140px" disabled={$session.readOnly} />
                      {/if}
                    </div>
                  </div>
                </div>
              </details>

              {#if !$session.readOnly}
                <div class="form-actions">
                  <button class="btn primary" type="button" disabled={savingWifi} on:click={() => saveRadioTuning(rr, selectedRadio)}>
                    {savingWifi ? 'Applying…' : 'Apply Wi-Fi Changes'}
                  </button>
                </div>
              {/if}
            </div>
          </div>
        {/if}

      {:else if tab === 'network' && isMonitored}
        {#if loadingNet}
          <div class="skel" style="height:100px"></div>
        {:else}
          {#if lanCfg}
            <h3 style="margin:0 0 8px;font-size:14px">LAN Address &amp; DHCP</h3>
            <div class="form-row">
              <label class="lbl" for="ap-lan-ip">LAN IPv4</label>
              <div class="ctl"><input id="ap-lan-ip" type="text" class="mono" bind:value={lanCfg.ipaddr} disabled={$session.readOnly} /></div>
            </div>
            <div class="form-row">
              <label class="lbl" for="ap-lan-mask">Netmask</label>
              <div class="ctl"><input id="ap-lan-mask" type="text" class="mono" bind:value={lanCfg.netmask} disabled={$session.readOnly} /></div>
            </div>
            <div style="display:flex;justify-content:flex-end;margin:10px 0 16px">
              <button class="btn primary" type="button" disabled={savingNet || $session.readOnly} on:click={saveBeaconLan}>
                {savingNet ? 'Applying…' : 'Save LAN Settings'}
              </button>
            </div>
          {/if}
          {#if wanCfg}
            <div class="form-row" style="border:0">
              <div class="lbl">WAN Protocol<small class="mono">{wanCfg.proto}</small></div>
              <div class="ctl">
                <button class="btn sm" type="button" disabled={$session.readOnly} on:click={() => { void reconnectWan(undefined, client()).then(() => toast('Reconnected WAN', 'info')); }}>Reconnect WAN</button>
              </div>
            </div>
          {/if}
        {/if}

      {:else if tab === 'firewall' && isMonitored}
        {#if loadingFw}
          <div class="skel" style="height:100px"></div>
        {:else}
          {#if fwDefaults}
            <div class="form-row">
              <div class="lbl">Software Flow Offloading<small>Fast-path NAT (bypasses SQM / Smart Queues)</small></div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" checked={fwDefaults.flowOffload} disabled={$session.readOnly} on:change={toggleFwOffload} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
          {/if}
          {#if fwZones.length}
            <div class="form-row">
              <div class="lbl">Firewall Zones</div>
              <div class="ctl" style="flex-wrap:wrap;gap:6px">
                {#each fwZones as z}<span class="chip">{z.name}: {z.input}/{z.forward}</span>{/each}
              </div>
            </div>
          {/if}
          {#each protectionFeatures as f}
            <div class="form-row">
              <div class="lbl">{f.label}<small>{f.desc}</small></div>
              <div class="ctl">
                {#if !f.installed}
                  <span class="hint">Not installed</span>
                {:else}
                  <label class="toggle">
                    <input type="checkbox" checked={f.enabled} disabled={$session.readOnly} on:change={() => toggleProtFeature(f)} />
                    <span class="track"></span><span class="knob"></span>
                  </label>
                {/if}
              </div>
            </div>
          {/each}
        {/if}

      {:else if tab === 'vpn' && isMonitored}
        {#if loadingVpn}
          <div class="skel" style="height:80px"></div>
        {:else if !vpnState || (!vpnState.wg.length && !vpnState.ovpn.length)}
          <p class="hint">No WireGuard or OpenVPN tunnels configured on this Monitored AP.</p>
        {:else}
          {#each vpnState.wg as wg}
            <div class="form-row">
              <div class="lbl">WireGuard ({wg.name})<small>{wg.role} · {wg.addresses.join(', ') || '—'}</small></div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" checked={!wg.disabled} disabled={$session.readOnly} on:change={async () => { await setWgEnabled(wg.id, wg.disabled, client()); await loadVpnTab(); }} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
          {/each}
          {#each vpnState.ovpn as ov}
            <div class="form-row">
              <div class="lbl">OpenVPN ({ov.name})<small>{ov.role}</small></div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" checked={ov.enabled} disabled={$session.readOnly} on:change={async () => { await setOvpnEnabled(ov.id, !ov.enabled, client()); await loadVpnTab(); }} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
          {/each}
        {/if}

      {:else if tab === 'software'}
        {#if swLoading && !swList}
          <div class="skel" style="height:72px;margin-bottom:14px"></div>
          <div class="skel" style="height:140px"></div>
        {:else}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:14px;flex:1;min-width:220px">
              <div class="devicon" style="width:46px;height:46px"><Icon name="i-pkg" size={22} /></div>
              <div style="min-width:0">
                <div style="font-size:15px;font-weight:700">Firmware · {swFw?.firmware ?? board?.firmware ?? 'OpenWRT'}</div>
                <div class="hint mono">{swFw?.target ?? ''} · {swFw?.kernel ?? ''}{swFreeKb !== null ? ` · ${(swFreeKb / 1024).toFixed(1)} MB free flash` : ''}</div>
              </div>
            </div>
            {#if swList?.pm && !$session.readOnly}
              <button class="btn sm" type="button" on:click={doFeedUpdate} disabled={swBusy}>
                <Icon name="i-refresh" size={14} /> Refresh package feed ({swList.pm})
              </button>
            {/if}
          </div>

          <!-- Flux Self-Update (matches Gateway Software UI) -->
          <div class="panel" style="box-shadow:none;margin-bottom:16px">
            <div class="panel-h" style="flex-wrap:wrap">
              <h2>Flux updates</h2>
              {#if swHasUpdate}
                <span class="statechip st-sched update-avail-chip">
                  <span class="udot" aria-hidden="true"></span>Update available
                </span>
                <Help text={`Version ${swTarget?.to.replace(/-r?\d+$/, '') ?? ''} is available. Clicking Check and Update checks the feed first and updates Flux on this beacon.`} />
              {/if}
              <span class="sub">installed {swInstalledVer}</span>
            </div>
            <div class="panel-b">
              {#if updApplying}
                <p style="margin:0;font-weight:600">{updStepMsg || 'Updating…'}</p>
                <p class="hint" style="margin:6px 0 0">Keep this page open while this beacon finishes updating.</p>
              {:else if updCheck?.problem}
                <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
                  <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>{updCheck.problem}</span></div>
                  <button class="btn primary" type="button" on:click={doBeaconCheckUpdate} disabled={updChecking}>{updChecking ? 'Checking…' : 'Check for updates'}</button>
                </div>
              {:else if updCheck?.feed === false}
                <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
                  <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>The Flux package feed is not configured on this beacon yet.</span></div>
                  <button class="btn" type="button" on:click={doBeaconCheckUpdate} disabled={updChecking}>{updChecking ? 'Checking…' : 'Check for updates'}</button>
                </div>
              {:else if swHasUpdate && swTarget}
                <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
                  <div style="flex:1;min-width:220px">
                    <div style="font-weight:700">Version {swTarget.to.replace(/-r?\d+$/, '')} is available</div>
                    <div class="hint mono">{updCheck?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
                    <div class="hint" style="margin-top:3px">{updCheckedAt ? 'Checked just now · auto-checks every 12h' : 'Ready to update'}</div>
                  </div>
                  <button class="btn good" type="button" on:click={() => (confirmSelfUpdateModal = true)} disabled={$session.readOnly || updChecking}>
                    {updChecking ? 'Checking…' : 'Check and Update'}
                  </button>
                </div>
              {:else}
                <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
                  <div style="flex:1;min-width:220px">
                    <div style="font-weight:600;color:var(--good)">{updCheck ? 'Flux is up to date.' : 'Check the package feed for a newer version of Flux.'}</div>
                    <div class="hint" style="margin-top:2px">{updCheckedAt ? 'Checked just now' : 'Tap to check package feed'}</div>
                  </div>
                  <button class="btn primary" type="button" on:click={doBeaconCheckUpdate} disabled={updChecking}>
                    {updChecking ? 'Checking…' : 'Check for updates'}
                  </button>
                </div>
              {/if}
            </div>
          </div>

          <!-- One-click Router Feature Apps -->
          <div class="panel" style="box-shadow:none;margin-bottom:16px">
            <div class="panel-h"><h2>Router Features &amp; Apps</h2><span class="sub">1-click install</span></div>
            <div class="panel-b ap-appgrid">
              {#each FEATURE_APPS as a}
                {@const inst = swInstalledNames.has(a.pkg) || swInstalledFeatureIds.has(a.id)}
                <div class="ap-appcard">
                  <div class="ap-appname">
                    <span>{a.label}</span>
                    <span class="statechip {inst ? 'st-ok' : 'st-sched'}">{inst ? 'Installed' : 'Available'}</span>
                  </div>
                  <div class="ap-apphint">{a.hint}</div>
                  {#if !inst && swList?.pm && !$session.readOnly}
                    <div style="margin-top:10px">
                      <button class="btn sm" type="button" on:click={() => doInstallPkg(a.pkg)} disabled={swBusy}>Install {a.pkg}</button>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>

          {#if swLog}
            <div class="panel" style="box-shadow:none;margin-bottom:16px">
              <div class="panel-h"><h2>Package Manager Output</h2><button class="btn sm ghost" type="button" style="margin-left:auto" on:click={() => (swLog = '')}>Clear</button></div>
              <div class="panel-b"><pre class="mono" style="margin:0;white-space:pre-wrap;font-size:12px;max-height:200px;overflow:auto">{swLog}</pre></div>
            </div>
          {/if}

          {#if swList && !swList.managed}
            <div class="panel" style="box-shadow:none"><div class="panel-b"><div class="caution"><Icon name="i-pkg" size={20} /><span>{swList.message}</span></div></div></div>
          {:else if swList}
            <div class="panel" style="box-shadow:none">
              <div class="panel-h"><h2>All Packages <span class="cnt-pill">{swList.packages.length}</span></h2><span class="sub">{swList.pm}</span></div>
              <div class="panel-b" style="padding-bottom:0;display:flex;gap:8px;flex-wrap:wrap">
                <input id="ap-pkg-search" type="search" bind:value={swSearch} placeholder="Search installed or available packages…" style="flex:1;min-width:200px;margin-bottom:12px" on:keydown={(e) => { if (e.key === 'Enter') void doSearchPkg(); }} />
                {#if swList.pm && !$session.readOnly}
                  <button class="btn" type="button" style="margin-bottom:12px" on:click={doSearchPkg} disabled={swSearching || !swSearch.trim()}>
                    {swSearching ? 'Searching…' : 'Search feed'}
                  </button>
                {/if}
              </div>

              {#if swSearchResults.length}
                <div class="panel-b" style="padding-top:0;border-bottom:1px solid var(--line-soft)">
                  <div class="hint" style="margin-bottom:8px">Available in feed for “{swSearch}”:</div>
                  {#each swSearchResults.slice(0, 15) as ap}
                    <div class="kv">
                      <span class="l mono"><b>{ap.name}</b> · {ap.version}</span>
                      <span class="r">
                        {#if swInstalledNames.has(ap.name)}
                          <span class="hint">installed</span>
                        {:else}
                          <button class="btn sm primary" type="button" on:click={() => doInstallPkg(ap.name)} disabled={swBusy}>Install</button>
                        {/if}
                      </span>
                    </div>
                  {/each}
                </div>
              {/if}

              <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
                <thead><tr><th>Package</th><th>Version</th><th style="text-align:right">Action</th></tr></thead>
                <tbody>
                  {#each swFiltered.slice(0, 200) as p}
                    <tr style="cursor:default">
                      <td><b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="ap-appbadge">{p.notable.label}</span>{/if}</td>
                      <td class="mono">{p.version}</td>
                      <td style="text-align:right;white-space:nowrap">
                        {#if swList.pm && !$session.readOnly}
                          <button class="btn sm ghost" type="button" on:click={() => (removePkgTarget = p.name)} disabled={swBusy}>Remove</button>
                        {/if}
                      </td>
                    </tr>
                  {/each}
                  {#if !swFiltered.length}<tr><td colspan="3" style="color:var(--muted);padding:22px">No matching packages installed.</td></tr>{/if}
                </tbody>
              </table></div>
              <div class="mcard-list">
                {#each swFiltered.slice(0, 200) as p}
                  <div class="mcard">
                    <div class="mcard-h">
                      <div><b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="ap-appbadge">{p.notable.label}</span>{/if}</div>
                      <span class="chip mono">{p.version}</span>
                    </div>
                    {#if swList.pm && !$session.readOnly}
                      <div class="mcard-actions">
                        <button class="btn sm ghost" type="button" on:click={() => (removePkgTarget = p.name)} disabled={swBusy}>Remove</button>
                      </div>
                    {/if}
                  </div>
                {/each}
                {#if !swFiltered.length}<div class="mcard-empty">No matching packages installed.</div>{/if}
              </div>
            </div>
          {/if}
        {/if}

      {:else if tab === 'admin'}
        {#if loadingAdmin}
          <div class="skel" style="height:120px"></div>
        {:else}
          <div class="panel" style="box-shadow:none;margin-bottom:16px">
            <div class="panel-h"><h2>Identity &amp; Hostname</h2></div>
            <div class="panel-b">
              <div class="form-row" style="border:0;padding-bottom:8px">
                <label class="lbl" for="ap-admin-host">Hostname<small>Shown on Beacons list, mDNS, and SSH prompt</small></label>
                <div class="ctl" style="display:flex;gap:8px;flex-wrap:wrap;width:100%">
                  <input id="ap-admin-host" type="text" bind:value={adminHostname} placeholder="e.g. office-beacon" style="flex:1 1 200px;min-width:0" disabled={$session.readOnly || savingAdmin} />
                  <button
                    class="btn primary"
                    type="button"
                    disabled={$session.readOnly || savingAdmin || !adminHostname.trim() || adminHostname.trim() === adminOrigHostname}
                    on:click={saveAdminHostname}
                  >{savingAdmin ? 'Saving…' : 'Save Hostname'}</button>
                </div>
              </div>
            </div>
          </div>

          <div class="panel" style="box-shadow:none">
            <div class="panel-h">
              <h2>Beacon Login Password</h2>
              {#if getVolatileAuthCreds()?.password && !$session.readOnly}
                <button
                  class="btn sm"
                  type="button"
                  style="margin-left:auto"
                  disabled={savingAdmin}
                  on:click={() => void saveAdminPassword(true)}
                >Sync password with Gateway</button>
              {/if}
            </div>
            <div class="panel-b">
              <p class="hint" style="margin:0 0 12px">
                Changes the <span class="mono">root</span> Web UI &amp; SSH password on {beacon.name || beacon.ip}. Keeping it identical to your Gateway password enables automatic seamless sign-in across your mesh.
              </p>
              <div class="form-row">
                <label class="lbl" for="ap-pw1">New password</label>
                <div class="ctl"><PasswordInput id="ap-pw1" bind:value={adminPw1} policy={true} placeholder="Minimum 12 characters" style="width:min(320px,100%);min-width:0" disabled={$session.readOnly || savingAdmin} autocomplete="new-password" /></div>
              </div>
              <div class="form-row" style="border:0">
                <label class="lbl" for="ap-pw2">Confirm password</label>
                <div class="ctl"><PasswordInput id="ap-pw2" bind:value={adminPw2} placeholder="Repeat password" style="width:min(320px,100%);min-width:0" disabled={$session.readOnly || savingAdmin} autocomplete="new-password" /></div>
              </div>
              {#if !$session.readOnly}
                <div class="form-actions">
                  <button
                    class="btn primary"
                    type="button"
                    disabled={savingAdmin || !adminPw1 || adminPw1 !== adminPw2}
                    on:click={() => void saveAdminPassword(false)}
                  >{savingAdmin ? 'Updating…' : 'Change Password'}</button>
                </div>
              {/if}
            </div>
          </div>
        {/if}

      {:else if tab === 'diag'}
        {#if loadingDiag}
          <div class="skel" style="height:100px"></div>
        {:else}
          <div class="form-row">
            <div class="lbl">
              Beacon Clock &amp; Time Sync
              <small>
                {#if timeState}
                  {timeState.routerEpochSec > 1_700_000_000 ? new Date(timeState.routerEpochSec * 1000).toLocaleString() : 'Clock unset'} · {Math.abs(timeState.driftSec)}s drift from browser
                {:else}
                  Clock state unavailable
                {/if}
              </small>
            </div>
            <div class="ctl">
              <button class="btn sm primary" type="button" disabled={syncingClock || $session.readOnly} on:click={doSyncClockAndCountry}>
                {syncingClock ? 'Syncing…' : 'Sync Clock & Country'}
              </button>
            </div>
          </div>

          <h3 style="margin:12px 0 8px;font-size:14px">Recent System Log</h3>
          <div class="logbox" style="max-height:240px;overflow:auto;font-family:var(--mono);font-size:12px;padding:10px;border:1px solid var(--line);border-radius:10px">
            {#if !logs.length}
              <span class="hint">No recent log lines.</span>
            {:else}
              {#each logs.slice(-50) as l}
                <div class={logLevelClass(l.priority)}>
                  <span style="opacity:.6">{formatClock(logTimeMs(l.time))} [{LOG_LEVELS[l.priority] || l.priority}]</span> {l.msg}
                </div>
              {/each}
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<LuciMap
  maxWidth="none"
  rows={[
    { what: 'Remote beacon LuCI interface', luci: `${luciUrl()}` },
    { what: 'Beacon mesh role & profile revision', luci: 'Flux → Beacons · flux.ap relay', config: '/etc/config/flux' }
  ]}
/>

<Modal
  open={rebootModal}
  title={`Reboot ${beacon.name || beacon.ip}?`}
  message="Connected clients on this access point will drop briefly (~60 seconds) while it restarts."
  confirmLabel={rebooting ? 'Rebooting…' : 'Reboot'}
  danger={true}
  busy={rebooting}
  onConfirm={doRebootBeacon}
  onCancel={() => (rebootModal = false)}
/>

<Modal
  open={modeModal}
  title={isMonitored ? 'Upgrade to Adopted AP?' : 'Switch to Monitored AP?'}
  message={isMonitored
    ? `Gateway Wi-Fi settings will overwrite local SSIDs on ${beacon.name || beacon.ip} and keep it synced.`
    : `${beacon.name || beacon.ip} will stop following Gateway Wi-Fi syncs and remain managed independently.`}
  confirmLabel={switchingMode ? 'Switching…' : (isMonitored ? 'Adopt & Sync Wi-Fi' : 'Switch to Monitored AP')}
  busy={switchingMode}
  onConfirm={doToggleBeaconMode}
  onCancel={() => (modeModal = false)}
/>

<Modal
  open={confirmSelfUpdateModal}
  title={`Check and update Flux on ${beacon.name || beacon.ip}?`}
  message="Flux will check the feed for the latest release and install it on this beacon. Your router settings stay untouched."
  confirmLabel="Check and Update"
  busy={updApplying}
  onCancel={() => (confirmSelfUpdateModal = false)}
  onConfirm={doBeaconSelfUpdate}
/>

<Modal
  open={!!removePkgTarget}
  title="Remove package?"
  message={`Remove "${removePkgTarget}" from ${beacon.name || beacon.ip}?`}
  confirmLabel="Remove"
  danger={true}
  busy={swBusy}
  onCancel={() => (removePkgTarget = '')}
  onConfirm={() => doRemovePkg(removePkgTarget)}
/>

<style>
  .ap-tabs {
    width: 100%;
    flex-wrap: nowrap;
    justify-content: space-between;
    overflow-x: auto;
    gap: 4px;
    max-width: 100%;
    scrollbar-width: none;
  }
  .ap-tabs button {
    padding: 8px 14px;
    font-size: 13.5px;
    white-space: nowrap;
    flex: 1 1 auto;
    text-align: center;
  }
  .ap-appgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); gap: 12px; }
  .ap-appcard { text-align: left; padding: 13px 14px; border: 1px solid var(--line-soft); border-radius: 12px; background: var(--panel-2); display: flex; flex-direction: column; }
  .ap-appname { font-weight: 700; font-size: 14.5px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .ap-apphint { color: var(--muted); font-size: 13px; margin-top: 4px; flex: 1; }
  .ap-appbadge { margin-left: 7px; font-size: 11px; font-weight: 700; letter-spacing: .3px; text-transform: uppercase; color: var(--accent-deep); background: var(--accent-soft); padding: 2px 7px; border-radius: 999px; vertical-align: middle; }
  :global(:root[data-theme="dark"]) .ap-appbadge { color: #60a5fa; }
</style>
