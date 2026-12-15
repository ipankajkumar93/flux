<script lang="ts">
  import { nodeNameOf, noteNodeName } from '../lib/nodeNames';
  import { onMount } from 'svelte';
  import Help from './Help.svelte';
  import Icon from './Icon.svelte';
  import LuciMap from './LuciMap.svelte';
  import Modal from './Modal.svelte';
  import PortRack from './PortRack.svelte';
  import { sortPorts } from '../lib/portView';
  import { shortFirmware } from '../lib/firmwareLabel';
  import QrCode from './QrCode.svelte';
  import IpDhcpRow from './IpDhcpRow.svelte';
  import { wifiQrPayload } from '../lib/qr';
  import PasswordInput from './PasswordInput.svelte';
  import { bandName, getBoard, getHardwareTelemetry, getLog, loadNetworkRangeMap, type NetworkRangeSummary, formatBytes, formatPortSpeed, formatUptime, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type BoardInfo, type Client, type HardwareTelemetry, type LogEntry } from '../lib/net';
  import { fetchIsolatedBeaconClients } from '../lib/fleet';
  import { kickClient, wake } from '../lib/devices';
  import {
    loadWireless, loadCountryList, saveWireless, addSsidToRadio, deleteSsid,
    addSharedSsidAcrossRadios, updateSharedSsidAcrossRadios, deleteSharedSsidAcrossRadios,
    channelOptions, channelOptionLabel, supportedWifiModes, wifiModeFromHtmode, widthOptionsForMode, switchWifiMode,
    txpowerRangeHint, bandEncOptions, pwStrength, keyProblem, ENC_OPTIONS, type WifiRadio, type WifiSsid
  } from '../lib/wireless';
  import { loadGuestState, saveGuest, setAllGuestsEnabled, createGuest, renumberGuestSubnet, type GuestNet, type GuestState } from '../lib/guest';
  import { loadIot, saveIotWifi, setAllIotEnabled, saveIotPolicy, renumberIotSubnet, addOptional5gIot, createIot, type IotNet, type IotSnapshot } from '../lib/iot';
  import { applyWiredAp, finalizeApServices, loadApState, savePreAdoptBackup, type ApState } from '../lib/apMode';
  import { LEAVE_NETWORK } from '../lib/leaveNetwork';
  import { loadLan, saveLan, type LanCfg } from '../lib/lan';
  import { loadWan, reconnectWan, type WanCfg } from '../lib/wan';
  import { loadFirewall, saveDefaults, type FwDefaults, type FwZone } from '../lib/firewall';
  import { serviceBootState, type ServiceBootState } from '../lib/services';
  import { loadProtection, setFeature, type Feature } from '../lib/protection';
  import { loadVpn, setWgEnabled, setOvpnEnabled, type VpnState } from '../lib/vpn';
  import { listPackages, refreshPackageFeed, searchAvailablePackages, installPackage, removePackage, getFirmware, getFreeStorageKb, featureAppsFor, type FwInfo, type SoftwareList, type Pkg } from '../lib/software';
  import { checkForUpdate, applyUpdate, type UpdateCheck } from '../lib/update';
  import { loadSystem, reboot, saveSystem, setPassword, type SysCfg } from '../lib/system';
  import { configureBeaconTimeAndCountry, readRouterTimeState, type RouterTimeState } from '../lib/timeSync';
  import { readGatewayMainWifiProfile, syncSingleAdoptedBeacon, type ManagedBeacon } from '../lib/meshSync';
  import { startRollbackConfirm } from '../lib/confirm';
  import { toast } from '../lib/toast';
  import { getVolatileAuthCreds } from '../lib/ubus';
  import { isIpv4, isSsidValid, passwordProblem } from '../lib/validate';
  import { t } from '../lib/i18n';
  import { autoAuthenticateBeacons, beaconAuthStates, signInBeacon, signInBeaconWithGatewayPassword, invalidateBeaconSession, getBeaconClient, getBeaconAuthState, isBeaconHttpAllowed, setBeaconHttpAllowed } from '../lib/beaconSession';
  import { bumpDeviceConfig, session } from '../lib/stores';

  export let beacon: ManagedBeacon;
  // Shared live name (renames from anywhere show here at once); IP as the last resort.
  $: beaconLabel = $nodeNameOf(beacon.ip, beacon.name) || beacon.ip;
  export let gatewayIp = '';
  export let gatewayProfileRev = '';
  export let onClose: () => void;
  /** Label of the back button: "Back" when it returns to the page that asked for a sign-in. */
  export let backLabel = 'Beacons';
  export let onRefreshBeacons: () => void | Promise<void> = () => {};
  export let onOpenHealth: ((ip: string) => void) | null = null;
  export let onAuthSuccess: ((ip: string) => void) | null = null;
  export let onRemoveBeacon: (() => void) | null = null;

  type DetailTab = 'overview' | 'clients' | 'wifi' | 'network' | 'firewall' | 'vpn' | 'admin' | 'software' | 'diag';

  $: isMonitored = beacon.mode === 'monitor';
  $: authMap = $beaconAuthStates;
  $: auth = authMap[beacon.ip] || getBeaconAuthState(beacon.ip);
  $: isOutOfSync = Boolean(!isMonitored && gatewayProfileRev && beacon.profile_rev && beacon.profile_rev !== gatewayProfileRev);

  let tab: DetailTab = 'overview';
  // Where each Manage tab's settings live in LuCI on the BEACON (OpenWrt 25.12 menus, verified on 25.12.6).
  const TAB_LUCI: Record<DetailTab, { what: string; luci: string; config?: string }[]> = {
    overview: [{ what: 'Router status, interfaces & memory', luci: 'Status → Overview' }],
    clients: [
      { what: 'Wi-Fi clients & DHCP leases', luci: 'Status → Overview → Associated Stations / Active DHCPv4 Leases' },
      { what: 'Static IP reservations', luci: 'Network → DHCP → Leases', config: '/etc/config/dhcp' }
    ],
    wifi: [
      { what: 'Radios, channels, width & power', luci: 'Network → Wireless → [Radio] → Edit → General Setup / Advanced Settings', config: '/etc/config/wireless' },
      { what: 'SSIDs, security & roaming (802.11r/k/v)', luci: 'Network → Wireless → [Radio] → [SSID] → Edit → Wireless Security / WLAN roaming', config: '/etc/config/wireless' }
    ],
    network: [
      { what: 'LAN / WAN interfaces & bridge', luci: 'Network → Interfaces (Devices tab for br-lan)', config: '/etc/config/network' },
      { what: 'DHCP server on the LAN', luci: 'Network → Interfaces → lan → Edit → DHCP Server', config: '/etc/config/dhcp' }
    ],
    firewall: [{ what: 'Zones, port forwards & traffic rules', luci: 'Network → Firewall → General Settings / Port Forwards / Traffic Rules', config: '/etc/config/firewall' }],
    vpn: [{ what: 'WireGuard interfaces & OpenVPN', luci: 'Network → Interfaces → [WireGuard iface] · VPN → OpenVPN', config: '/etc/config/network · /etc/config/openvpn' }],
    software: [{ what: 'Installed packages', luci: 'System → Software' }],
    admin: [
      { what: 'Hostname & time zone', luci: 'System → System → General Settings', config: '/etc/config/system' },
      { what: 'Login password', luci: 'System → Administration → Router Password' }
    ],
    diag: [
      { what: 'System & kernel log', luci: 'Status → System Log → System Log / Kernel Log' },
      { what: 'Clock & NTP', luci: 'System → System → Time Synchronization', config: '/etc/config/system' }
    ]
  };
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
  /** The node's own interfaces and DHCP pools (for the "IP & DHCP range" row, as on Main Wi-Fi). */
  let netRanges: Record<string, NetworkRangeSummary> = {};
  let radioOrigs: string[] = [];
  let countries: { code: string; name: string }[] = [];
  let selectedRadio = 0;
  let selectedSsid = 0;
  let mainBandMode: number | 'all' = 0;
  let allSsidNew = '';
  let allEncNew = 'sae-mixed';
  let allKeyNew = '';
  let editSharedOrig = '';
  let editSharedSsid = '';
  let editSharedEnc = 'sae-mixed';
  let editSharedKey = '';
  let showAddPerBand = false;
  let perBandNewSsid = '';
  let perBandNewEnc = 'sae-mixed';
  let perBandNewKey = '';
  let perBandNewIso = false;
  let wifiSubTab: 'main' | 'guest' | 'iot' = 'main';
  let loadingWifi = false;
  let savingWifi = false;

  $: sharedSsids = (() => {
    if (!isMonitored || radios.length < 2) return [] as WifiSsid[];
    const seen = new Set<string>();
    const out: WifiSsid[] = [];
    for (const candidate of radios[0]?.ssids ?? []) {
      if (!candidate.ssid || seen.has(candidate.ssid)) continue;
      if (radios.every((rr) => rr.ssids.some((x) => x.ssid === candidate.ssid))) {
        seen.add(candidate.ssid);
        out.push(candidate);
      }
    }
    return out;
  })();

  let guestState: GuestState | null = null;
  let loadingGuest = false;
  let savingGuestId = '';
  let guestBusyAll = false;
  let creatingGuest = false;
  let newGuestSsid = 'OpenWrt-Guest';
  let newGuestEnc = 'sae-mixed';
  let newGuestKey = '';

  let iotSnap: IotSnapshot | null = null;
  let loadingIot = false;
  let savingIotId = '';
  let savingIotPolicy = false;
  let iotBusyAll = false;
  let creatingIot = false;
  let iotAllowWan = true;
  let iotAllowLanToIot = true;
  let iotCreateSsid = 'OpenWrt-IoT';
  let iotCreateEnc = 'psk2';
  let iotCreateKey = '';
  let iotCreate5g = false;
  let iotShowCreate = false;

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
  /** An access-point router often runs without its firewall; its zones then protect nothing. */
  let fwBoot: ServiceBootState = 'unknown';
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
  let modeRestoreSnapshot = false;
  let modeLoading = false;
  let modeApState: ApState | null = null;
  let modeIncludeWanPort = true;
  let modeDisableServices = true;
  let modeApIp = '';
  let modeApMask = '255.255.255.0';
  let modeApGw = '';
  let modeApDns = '';

  function client() {
    return getBeaconClient(beacon.ip);
  }

  function luciUrl(): string {
    const scheme = auth.scheme || 'http';
    return `${scheme}://${beacon.ip}/cgi-bin/luci`;
  }

  // Explicit consent (S-10): the Gateway's own password is only sent to a router the admin picks here.
  async function doLoginWithGatewayPassword() {
    signingIn = true;
    loginErr = '';
    try {
      await signInBeaconWithGatewayPassword(beacon.ip);
      toast(`Connected to ${beaconLabel}`, 'success');
      onAuthSuccess?.(beacon.ip);
      await loadTabData(tab);
    } catch (e) {
      loginErr = (e instanceof Error && e.message) || 'Sign-in failed — check password or reachability.';
    } finally {
      signingIn = false;
    }
  }

  async function doLogin() {
    if (!loginUser.trim()) {
      loginErr = 'Enter the username for this beacon.';
      return;
    }
    signingIn = true;
    loginErr = '';
    try {
      await signInBeacon(beacon.ip, loginUser.trim(), loginPass);
      loginPass = '';
      toast(`Connected to ${beaconLabel}`, 'success');
      onAuthSuccess?.(beacon.ip);
      await loadTabData(tab);
    } catch (e: any) {
      loginErr = e?.message || 'Sign-in failed — check password or reachability.';
    } finally {
      signingIn = false;
    }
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

  async function syncBackAfterMutation(reloadCurrent = true) {
    await client().call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
    await Promise.resolve(onRefreshBeacons());
    bumpDeviceConfig();
    if (reloadCurrent) {
      if (tab !== 'overview') await loadOverview();
      await loadTabData(tab);
    }
  }

  async function loadClientsList() {
    loadingClients = true;
    try {
      clients = await fetchIsolatedBeaconClients(client(), {
        gatewayIp,
        excludeIps: gatewayIp ? [gatewayIp] : []
      });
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
      const [loaded, ranges] = await Promise.all([
        loadWireless(c),
        loadNetworkRangeMap(c).catch(() => ({} as Record<string, NetworkRangeSummary>))
      ]);
      netRanges = ranges;
      radios = loaded;
      radioOrigs = loaded.map((r) => JSON.stringify(r));
      selectedRadio = Math.min(selectedRadio, Math.max(0, loaded.length - 1));
      selectedSsid = 0;
      if (!isMonitored || loaded.length < 2) {
        mainBandMode = selectedRadio;
      } else if (mainBandMode !== 'all') {
        mainBandMode = selectedRadio;
      }
      if (loaded[0]?.id) {
        countries = await loadCountryList(loaded[0].id, c).catch(() => []);
      }
      if (!isMonitored) {
        wifiSubTab = 'main';
      } else {
        await Promise.all([loadGuestTab(), loadIotTab()]);
      }
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon Wi-Fi', 'error');
    } finally {
      loadingWifi = false;
    }
  }

  async function createSharedBeaconSsid() {
    if ($session.readOnly || savingWifi || !radios.length) return;
    const s = allSsidNew.trim();
    if (!isSsidValid(s)) { toast('SSID must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(allEncNew, allKeyNew);
    if (bad) { toast(bad, 'error'); return; }
    savingWifi = true;
    try {
      await addSharedSsidAcrossRadios(radios, s, allEncNew, allKeyNew, client());
      allSsidNew = '';
      allKeyNew = '';
      startRollbackConfirm(`Add shared Wi-Fi "${s}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not create Wi-Fi across all bands', 'error');
    } finally {
      savingWifi = false;
    }
  }

  function startEditSharedBeaconSsid(sh: WifiSsid) {
    editSharedOrig = sh.ssid;
    editSharedSsid = sh.ssid;
    editSharedEnc = sh.encryption;
    editSharedKey = sh.key;
  }

  async function saveEditSharedBeaconSsid() {
    if ($session.readOnly || savingWifi || !editSharedOrig) return;
    const next = editSharedSsid.trim();
    if (!isSsidValid(next)) { toast('SSID must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(editSharedEnc, editSharedKey);
    if (bad) { toast(bad, 'error'); return; }
    savingWifi = true;
    try {
      await updateSharedSsidAcrossRadios(radios, editSharedOrig, next, editSharedEnc, editSharedKey, client());
      editSharedOrig = '';
      startRollbackConfirm(`Update shared Wi-Fi "${next}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not update shared Wi-Fi', 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function removeSharedBeaconSsid(targetSsid: string) {
    if ($session.readOnly || savingWifi || !targetSsid) return;
    savingWifi = true;
    try {
      await deleteSharedSsidAcrossRadios(radios, targetSsid, client());
      startRollbackConfirm(`Remove "${targetSsid}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not remove shared Wi-Fi', 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function addPerBandBeaconSsid(rr: WifiRadio) {
    if ($session.readOnly || savingWifi) return;
    const s = perBandNewSsid.trim();
    if (!isSsidValid(s)) { toast('SSID must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(perBandNewEnc, perBandNewKey, rr.band, false);
    if (bad) { toast(bad, 'error'); return; }
    savingWifi = true;
    try {
      await addSsidToRadio(rr.id, s, perBandNewEnc, perBandNewKey, perBandNewIso, 'lan', rr.band, client());
      perBandNewSsid = '';
      perBandNewKey = '';
      showAddPerBand = false;
      startRollbackConfirm(`Add SSID "${s}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not add SSID', 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function deletePerBandBeaconSsid(ss: WifiSsid) {
    if ($session.readOnly || savingWifi || !ss.ifaceId) return;
    savingWifi = true;
    try {
      await deleteSsid(ss.ifaceId, client());
      selectedSsid = 0;
      startRollbackConfirm(`Delete SSID "${ss.ssid}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not delete SSID', 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function loadGuestTab() {
    if (!isMonitored) return;
    loadingGuest = true;
    try {
      guestState = await loadGuestState(client());
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon Guest Wi-Fi', 'error');
    } finally {
      loadingGuest = false;
    }
  }

  async function loadIotTab() {
    if (!isMonitored) return;
    loadingIot = true;
    try {
      const snap = await loadIot(client());
      iotSnap = snap;
      iotAllowWan = snap.policy.allowWan;
      iotAllowLanToIot = snap.policy.allowLanToIot;
    } catch (e: any) {
      toast(e?.message || 'Could not load beacon IoT Wi-Fi', 'error');
    } finally {
      loadingIot = false;
    }
  }

  function refreshActiveWifiSubTab() {
    if (!isMonitored || wifiSubTab === 'main') void loadWifiTab();
    else if (wifiSubTab === 'guest') void loadGuestTab();
    else void loadIotTab();
  }

  async function saveBeaconGuest(g: GuestNet) {
    if ($session.readOnly || savingGuestId) return;
    if (!isSsidValid(g.ssid)) { toast('Guest SSID must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(g.encryption, g.key, g.band, false);
    if (bad) { toast(bad, 'error'); return; }
    savingGuestId = g.ifaceId;
    try {
      await saveGuest(g, client());
      startRollbackConfirm(`Guest Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not save Guest Wi-Fi', 'error');
    } finally {
      savingGuestId = '';
    }
  }

  async function toggleAllBeaconGuests(enabled: boolean) {
    if (!guestState?.guests.length || $session.readOnly || guestBusyAll) return;
    guestBusyAll = true;
    try {
      await setAllGuestsEnabled(guestState.guests, enabled, client());
      startRollbackConfirm(`Toggle Guest Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not update Guest Wi-Fi', 'error');
    } finally {
      guestBusyAll = false;
    }
  }

  async function createBeaconGuest() {
    if ($session.readOnly || creatingGuest) return;
    if (!isSsidValid(newGuestSsid)) { toast('Guest SSID must be 1–32 bytes', 'error'); return; }
    if (newGuestEnc !== 'none' && newGuestEnc !== 'owe') {
      const bad = keyProblem(newGuestEnc, newGuestKey || 'GuestPass123!', '?', false);
      if (newGuestKey && bad) { toast(bad, 'error'); return; }
    }
    creatingGuest = true;
    try {
      await createGuest(newGuestSsid.trim(), newGuestKey.trim() || undefined, newGuestEnc, client());
      startRollbackConfirm(`Create Guest Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not create Guest Wi-Fi', 'error');
    } finally {
      creatingGuest = false;
    }
  }

  async function renumberBeaconGuest() {
    if ($session.readOnly) return;
    try {
      const nextIp = await renumberGuestSubnet(guestState?.suggestedFreeIp || undefined, client());
      startRollbackConfirm(`Guest subnet ${nextIp} on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not renumber Guest subnet', 'error');
    }
  }

  async function saveBeaconIotWifi(n: IotNet) {
    if ($session.readOnly || savingIotId) return;
    if (!isSsidValid(n.ssid)) { toast('IoT SSID must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(n.encryption, n.key, n.band, false);
    if (bad) { toast(bad, 'error'); return; }
    savingIotId = n.ifaceId;
    try {
      await saveIotWifi(n, client());
      startRollbackConfirm(`IoT Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not save IoT Wi-Fi', 'error');
    } finally {
      savingIotId = '';
    }
  }

  async function toggleAllBeaconIot(enabled: boolean) {
    if (!iotSnap?.nets.length || $session.readOnly || iotBusyAll) return;
    iotBusyAll = true;
    try {
      await setAllIotEnabled(iotSnap.nets, enabled, client());
      startRollbackConfirm(`Toggle IoT Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not update IoT Wi-Fi', 'error');
    } finally {
      iotBusyAll = false;
    }
  }

  async function saveBeaconIotPolicy() {
    if ($session.readOnly || savingIotPolicy) return;
    savingIotPolicy = true;
    try {
      await saveIotPolicy({ allowWan: iotAllowWan, allowLanToIot: iotAllowLanToIot }, client());
      startRollbackConfirm(`IoT isolation policy on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not save IoT policy', 'error');
    } finally {
      savingIotPolicy = false;
    }
  }

  async function renumberBeaconIot() {
    if ($session.readOnly) return;
    try {
      const nextIp = await renumberIotSubnet(undefined, client());
      startRollbackConfirm(`IoT subnet ${nextIp} on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not renumber IoT subnet', 'error');
    }
  }

  async function addBeaconIot5g(devId: string) {
    if (!iotSnap?.nets[0] || $session.readOnly) return;
    try {
      await addOptional5gIot(iotSnap.nets[0], devId, client());
      startRollbackConfirm(`Add 5 GHz IoT on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not add 5 GHz IoT SSID', 'error');
    }
  }

  async function createBeaconIot() {
    if ($session.readOnly || creatingIot) return;
    if (!isSsidValid(iotCreateSsid)) { toast('IoT SSID must be 1–32 bytes', 'error'); return; }
    if (iotCreateKey && iotCreateEnc !== 'none' && iotCreateEnc !== 'owe') {
      const bad = keyProblem(iotCreateEnc, iotCreateKey, '24', false);
      if (bad) { toast(bad, 'error'); return; }
    }
    creatingIot = true;
    try {
      await createIot(
        {
          ssid: iotCreateSsid.trim(),
          encryption: iotCreateEnc,
          ...(iotCreateKey.trim() ? { key: iotCreateKey.trim() } : {}),
          enable5g: iotCreate5g,
          allowWan: iotAllowWan,
          allowLanToIot: iotAllowLanToIot
        },
        client()
      );
      iotShowCreate = false;
      startRollbackConfirm(`Create IoT Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not create IoT Wi-Fi', 'error');
    } finally {
      creatingIot = false;
    }
  }

  async function loadAdminTab() {
    loadingAdmin = true;
    try {
      adminSys = await loadSystem(client());
      adminHostname = adminSys.hostname || beaconLabel || 'OpenWrt';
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
      noteNodeName(beacon.ip, h); // every screen shows the new name now
      // Trigger beacon's _ensure_umdns immediately so Gateway discovers the new hostname
      await client().call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
      bumpDeviceConfig();
      toast(`Renamed beacon to ${h}`, 'success');
      await syncBackAfterMutation(true);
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
      toast(syncWithGateway ? `Synced login password with Gateway on ${beaconLabel}` : `Login password updated on ${beaconLabel}`, 'success');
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
      const [fw, prot, svc] = await Promise.all([
        loadFirewall(c).catch(() => null),
        loadProtection(c).catch(() => []),
        serviceBootState('firewall', c)
      ]);
      fwBoot = svc;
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
      const [fw, list, free] = await Promise.all([
        getFirmware(c).catch(() => null),
        listPackages(c).catch(() => null),
        getFreeStorageKb(c).catch(() => null)
      ]);
      swFw = fw;
      swList = list;
      swFreeKb = free;
    } finally {
      swLoading = false;
    }
    // Check Flux update feed non-blockingly so Software never gets stuck waiting on remote apk/opkg fetch
    void doBeaconCheckUpdate();
  }

  async function doBeaconCheckUpdate() {
    if (updChecking) return;
    updChecking = true;
    try {
      updCheck = await checkForUpdate(client());
      updCheckedAt = Date.now();
    } catch (e: any) {
      if (!updCheck) updCheck = { feed: true, items: [], problem: e?.message || 'Could not reach the package feed.' } as any;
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

  async function ensureAutoAuthAndLoad() {
    if (!auth.authenticated && beacon.ip) {
      await autoAuthenticateBeacons([beacon.ip]).catch(() => {});
    }
    if (getBeaconAuthState(beacon.ip).authenticated) {
      await loadTabData(tab);
    }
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
      void ensureAutoAuthAndLoad();
    }
  }

  function selectTab(next: DetailTab) {
    tab = next;
    if (auth.authenticated) void loadTabData(next);
  }

  onMount(() => {
    void ensureAutoAuthAndLoad();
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
      beacon = { ...beacon, profile_rev: res.profileRev || gatewayProfileRev };
      toast(`Synced Gateway Wi-Fi to ${beaconLabel}`, 'success');
      await syncBackAfterMutation(true);
    } finally {
      syncingWifi = false;
    }
  }

  async function doSyncClockAndCountry() {
    if ($session.readOnly || syncingClock) return;
    syncingClock = true;
    try {
      const gw = await readGatewayMainWifiProfile().catch(() => null);
      // Without the Gateway profile the country would read as empty and be deleted from the beacon's radios.
      if (!gw) throw new Error('Could not read the Gateway Wi-Fi settings, so nothing was changed.');
      const sysGw = await loadLan().catch(() => null);
      const gwIp = gatewayIp || sysGw?.ipaddr || '';
      await configureBeaconTimeAndCountry(
        {
          gatewayIp: gwIp,
          country: gw?.country ?? '',
          applyTimezone: false,
          applyCountry: true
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

  /** Wi-Fi network shown in the "Share QR" dialog (same dialog as Main Wi-Fi). */
  let qrSsid: WifiRadio['ssids'][number] | null = null;
  /** Unsaved edits on a radio (inputs passed explicitly so the template re-evaluates). */
  const radioDirty = (r: WifiRadio, orig: string | undefined) => Boolean(orig) && JSON.stringify(r) !== orig;
  /** Discards unsaved edits on one radio (Main Wi-Fi's Revert). */
  function revertRadio(idx: number) {
    if (!radioOrigs[idx]) return;
    radios[idx] = JSON.parse(radioOrigs[idx]) as WifiRadio;
    radios = radios;
  }

  async function saveRadioTuning(r: WifiRadio, idx: number) {
    if ($session.readOnly || savingWifi) return;
    savingWifi = true;
    try {
      const orig = radioOrigs[idx] ? (JSON.parse(radioOrigs[idx]) as WifiRadio) : undefined;
      if (!isMonitored) {
        // Save radio tuning & channel in a single rollback transaction (never stack two apply calls).
        await saveWireless(r, orig, client(), { radioOnly: true });
      } else {
        for (const s of r.ssids) {
          if (!isSsidValid(s.ssid)) { toast('SSID must be 1–32 bytes', 'error'); savingWifi = false; return; }
          const bad = keyProblem(s.encryption, s.key, r.band, false);
          if (bad) { toast(bad, 'error'); savingWifi = false; return; }
        }
        await saveWireless(r, orig, client());
      }
      startRollbackConfirm(`Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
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
      startRollbackConfirm(`LAN IP update on ${beaconLabel}`, {
        client: client(),
        onKeep: () => { void syncBackAfterMutation(true); },
        onRevert: () => { void syncBackAfterMutation(true); }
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
      if (fresh.problem) throw new Error(fresh.problem);
      if (fresh.feed === false) throw new Error('The Flux package feed is not configured on this router yet.');
      if (!fresh.items.length) {
        toast(`${beaconLabel} is already up to date.`, 'info');
        return;
      }
      await applyUpdate(fresh, (s) => { updStepMsg = s; }, client());
      toast(`Updated Flux on ${beaconLabel}`, 'success');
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
      toast(`Very low storage space (${swFreeKb} KB free) — installation skipped`, 'error');
      return;
    }
    swBusy = true;
    swLog = `Installing ${pkgName}…`;
    try {
      const r = await installPackage(pm, pkgName, client());
      swLog = r.log || (r.ok ? `${pkgName} installed.` : `Failed to install ${pkgName}.`);
      toast(r.ok ? `Installed ${pkgName} on ${beaconLabel}` : 'Install failed', r.ok ? 'success' : 'error');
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
      invalidateBeaconSession(beacon.ip);
      rebootModal = false;
      toast(`${beaconLabel} is rebooting (~60s).`, 'success');
    } catch (e: any) {
      toast(e?.message || 'Reboot failed', 'error');
    } finally {
      rebooting = false;
    }
  }

  async function openModeModal() {
    modeRestoreSnapshot = false;
    modeApState = null;
    modeModal = true;
    if (isMonitored) {
      modeLoading = true;
      try {
        const st = await loadApState(client()).catch(() => null);
        modeApState = st;
        modeApIp = st?.lanIp || beacon.ip;
        modeApMask = st?.lanNetmask || '255.255.255.0';
        modeApGw = gatewayIp || st?.lanGateway || '';
        modeApDns = gatewayIp || st?.lanDns || '';
        modeIncludeWanPort = st ? (st.canBridgeWanPort && !st.wanInLanBridge ? true : st.wanInLanBridge) : true;
        modeDisableServices = true;
      } finally {
        modeLoading = false;
      }
    }
  }

  async function doToggleBeaconMode() {
    if ($session.readOnly || switchingMode) return;
    switchingMode = true;
    try {
      const c = client();
      const nextMode = isMonitored ? 'adopt' : 'monitor';
      if (nextMode === 'monitor') {
        const res = await c.call<any>('flux.mesh', 'set_mode', {
          mode: 'monitor',
          restore_snapshot: modeRestoreSnapshot
        });
        if (res && (res.ok === false || res.ok === 0)) {
          throw new Error(res.message || 'Could not switch to Monitored AP.');
        }
        beacon = { ...beacon, mode: 'monitor', profile_rev: '' };
        modeModal = false;
        await syncBackAfterMutation(true);
        toast(
          modeRestoreSnapshot
            ? `Switched ${beaconLabel} to Monitored AP and restored pre-Adopt settings.`
            : `Switched ${beaconLabel} to Monitored AP.`,
          'success'
        );
      } else {
        if (modeApIp.trim() && !isIpv4(modeApIp.trim())) {
          throw new Error('Enter a valid router address.');
        }
        const gw = await readGatewayMainWifiProfile();
        // Back up the current (pre-Adopt) settings first: set_mode adopt saves one only after the
        // network below was converted, which is too late to undo the WAN-port bridge later.
        await savePreAdoptBackup(c);
        const resolvedGwIp = modeApGw.trim() || gatewayIp || '192.168.1.1';
        const resolvedDnsIp = modeApDns.trim() || resolvedGwIp;
        const payload = {
          mesh_id: gw.meshId || 'flux',
          country: gw.country,
          profile_rev: gw.profileRev,
          ssids: gw.ssids
        };

        const finishAdoptAfterNetworkReady = async () => {
          await finalizeApServices(modeDisableServices, c);
          const res = await c.call<any>('flux.mesh', 'set_mode', { mode: 'adopt', payload });
          if (res && (res.ok === false || res.ok === 0)) {
            throw new Error(res.message || 'Could not upgrade to Adopted AP.');
          }
          await configureBeaconTimeAndCountry(
            {
              gatewayIp: resolvedGwIp,
              country: gw.country,
              applyTimezone: false,
              applyCountry: true
            },
            c
          ).catch(() => {});
          beacon = { ...beacon, mode: 'adopt', profile_rev: res?.profile_rev || gw.profileRev };
          if (tab === 'network' || tab === 'firewall' || tab === 'vpn') tab = 'overview';
          wifiSubTab = 'main';
          mainBandMode = 0;
          await syncBackAfterMutation(true);
          toast(`Upgraded ${beaconLabel} to Adopted AP and synced Gateway Wi-Fi.`, 'success');
        };

        if (modeApState && modeApState.currentMode !== 'wired_ap') {
          await applyWiredAp(
            {
              state: modeApState,
              lanProto: 'static',
              lanIp: modeApIp.trim() || beacon.ip,
              lanNetmask: modeApMask.trim() || '255.255.255.0',
              lanGateway: resolvedGwIp,
              lanDns: resolvedDnsIp,
              includeWanPort: modeIncludeWanPort,
              disableServices: modeDisableServices,
              syncWifi: false,
              wifiSsid: '',
              wifiEncryption: 'sae-mixed',
              wifiKey: '',
              fastRoaming: true
            },
            c
          );
          modeModal = false;
          startRollbackConfirm(`Upgrade ${beaconLabel} to Adopted AP`, {
            client: c,
            timeout: 90,
            onKeep: () => { void finishAdoptAfterNetworkReady().catch((err: any) => toast(err?.message || 'Could not finish Adopted AP setup', 'error')); },
            onRevert: () => {
              toast('Upgrade cancelled — router network settings reverted.', 'info');
              void syncBackAfterMutation(true);
            }
          });
        } else {
          await finishAdoptAfterNetworkReady();
          modeModal = false;
        }
      }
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
      <button class="btn sm" type="button" style="min-width:auto;height:32px;padding:0 12px" on:click={onClose}>← {backLabel}</button>
      <span class="hcard-ic tone-good" style="width:34px;height:34px;border-radius:9px" aria-hidden="true">
        <Icon name="d-router" size={17} />
      </span>
      <div style="min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h2 style="margin:0;font-size:16px">{beaconLabel}</h2>
          <span class="statechip {isMonitored ? 'st-sched' : 'st-ok'}">{isMonitored ? 'Monitored AP' : 'Adopted AP'}</span>
          <span class="chip" style="margin:0">{beacon.backhaul === 'wireless' ? (beacon.signal != null && beacon.signal !== '' ? `Wireless (${beacon.signal} dBm)` : 'Wireless backhaul') : 'Wired backhaul'}</span>
          {#if isOutOfSync}
            <span class="statechip st-paused">Out of sync</span>
          {/if}
        </div>
        <div class="mono hint" style="font-size:12px">{beacon.ip}{auth.authenticated ? ` · signed in (${auth.scheme === 'http' ? 'http — unencrypted' : auth.scheme || 'https'})` : ''}</div>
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
        >{syncingWifi ? 'Syncing…' : 'Sync Wi-Fi'}</button>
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
      {#if onRemoveBeacon}
        <button class="btn sm danger" type="button" style="min-width:auto;height:32px;padding:0 12px" disabled={$session.readOnly} on:click={onRemoveBeacon}>Remove</button>
      {/if}
    </div>
  </div>

  {#if !auth.authenticated}
    <div class="panel-b" style="max-width:480px;margin:8px auto">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <span class="hcard-ic" style="width:32px;height:32px;border-radius:9px" aria-hidden="true"><Icon name="i-lock" size={16} /></span>
        <h3 style="margin:0;font-size:15.5px">Sign in to {beaconLabel}</h3>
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
        {#if loginErr}<p style="color:var(--crit);font-size:13px;margin:0" role="alert">{loginErr}</p>{/if}
        {#if auth.httpsRequired && !isBeaconHttpAllowed(beacon.ip)}
          <div class="hint" style="display:grid;gap:8px;margin:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px">
            <span><b>Unencrypted sign-in?</b> This router does not answer over HTTPS. Signing in over plain HTTP sends your password across the local network unencrypted. Install <span class="mono">flux-full</span> on it for HTTPS, or allow HTTP for this router only (until you close this tab).</span>
            <div><button class="btn sm" type="button" disabled={signingIn} on:click={() => { setBeaconHttpAllowed(beacon.ip, true); void doLogin(); }}>Allow HTTP for {beacon.ip} and connect</button></div>
          </div>
        {/if}
        <div class="hint" style="display:grid;gap:8px;margin:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px">
          <span>{t('beacon.useGatewayPasswordHint', { ip: beacon.ip })}</span>
          <div><button class="btn sm" type="button" disabled={signingIn} on:click={() => void doLoginWithGatewayPassword()}>{t('beacon.useGatewayPassword')}</button></div>
        </div>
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
            <div class="tile"><div class="k">Firmware</div><div class="v" style="font-size:15px" title={board?.firmware || ''}>{board?.firmware ? shortFirmware(board.firmware) : '—'}</div></div>
            <div class="tile"><div class="k">Uptime</div><div class="v" style="font-size:15px">{formatUptime(uptimeSec)}</div></div>
            <div class="tile"><div class="k">CPU / RAM</div><div class="v" style="font-size:15px">{cpuUsedPct ?? '—'}% / {memUsedPct}%</div></div>
          </div>

          {#if hw?.ports?.length}
            <h3 style="margin:0 0 8px;font-size:14px">Physical Ports</h3>
            <!-- Same port graphic as the Overview page (components/PortRack.svelte). -->
            <div style="margin-bottom:16px"><PortRack ports={sortPorts(hw.ports)} /></div>
          {/if}

          <div class="form-row" style="border:0;padding-top:6px">
            <div class="lbl">
              Beacon mode
              <small>{isMonitored ? 'Monitored AP manages its own Wi-Fi and DHCP/router settings.' : 'Adopted AP follows Gateway Wi-Fi and stays in Wired AP bridge mode.'}</small>
            </div>
            <div class="ctl" style="gap:8px;flex-wrap:wrap">
              <button class="btn sm" type="button" disabled={$session.readOnly} on:click={openModeModal}>
                {isMonitored ? 'Upgrade to Adopted AP' : 'Switch to Monitored AP'}
              </button>
              {#if onOpenHealth}
                <button class="btn sm" type="button" on:click={() => onOpenHealth?.(beacon.ip)}>Open Config Health</button>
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
            <span class="spin-ic" class:spinning={loadingClients}><Icon name="i-refresh" size={14} /></span> Refresh
          </button>
        </div>
        {#if loadingClients}
          <div class="skel" style="height:100px"></div>
        {:else if !clients.length}
          <p class="hint">No devices are connected to this router right now.</p>
        {:else}
          <div style="overflow-x:auto">
            <table class="clients">
              <thead><tr><th>Device</th><th>IP / MAC</th><th>Connection</th><th style="text-align:right">Actions</th></tr></thead>
              <tbody>
                {#each clients as c}
                  <tr>
                    <td><b>{c.name || c.mac}</b></td>
                    <td class="mono" style="font-size:12px">{c.ip || '—'} · {c.mac}</td>
                    <td>{bandName[c.band] ?? bandName['?']}{c.signalDbm ? ` (${c.signalDbm} dBm)` : ''}</td>
                    <td style="text-align:right">
                      <div style="display:inline-flex;gap:6px">
                        <!-- Same Kick/Wake buttons as the Devices page and device drawer. -->
                        {#if c.ifname}
                          <button class="btn sm danger" type="button" disabled={$session.readOnly} on:click={() => doKick(c)} title="Disconnect from Wi-Fi"><Icon name="i-wifi" size={14} /> Kick</button>
                        {/if}
                        <button class="btn sm wake" type="button" disabled={$session.readOnly} on:click={() => doWake(c)} title="Wake-on-LAN"><Icon name="i-power" size={14} /> Wake</button>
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
            <span>Main LAN Wi-Fi SSIDs, security, passwords, and Country are <b>Managed by Gateway</b>. Only Mode, Channel, Width, Transmit power, and Radio On/Off can be tuned locally on an Adopted AP.</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn sm" type="button" disabled={loadingWifi} on:click={loadWifiTab}>
                <span class="spin-ic" class:spinning={loadingWifi}><Icon name="i-refresh" size={14} /></span> Refresh
              </button>
              <button class="btn sm primary" type="button" disabled={syncingWifi || $session.readOnly} on:click={doSyncWifi}>
                {syncingWifi ? 'Syncing…' : 'Sync Wi-Fi'}
              </button>
            </div>
          </div>
        {:else}
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;flex-wrap:wrap">
            <div class="seg" role="tablist" aria-label="Beacon Wi-Fi categories">
              <button type="button" class:active={wifiSubTab === 'main'} on:click={() => (wifiSubTab = 'main')}>
                Main Wi-Fi
              </button>
              <button type="button" class:active={wifiSubTab === 'guest'} on:click={() => { wifiSubTab = 'guest'; if (!guestState) void loadGuestTab(); }}>
                Guest Wi-Fi {#if guestState?.guests.length}<span class="cnt-pill" style="margin-left:6px">{guestState.guests.length}</span>{/if}
              </button>
              <button type="button" class:active={wifiSubTab === 'iot'} on:click={() => { wifiSubTab = 'iot'; if (!iotSnap) void loadIotTab(); }}>
                IoT Wi-Fi {#if iotSnap?.nets.length}<span class="cnt-pill" style="margin-left:6px">{iotSnap.nets.length}</span>{/if}
              </button>
            </div>
            <button class="btn sm" type="button" disabled={loadingWifi || loadingGuest || loadingIot} on:click={refreshActiveWifiSubTab}>
              <span class="spin-ic" class:spinning={loadingWifi || loadingGuest || loadingIot}><Icon name="i-refresh" size={14} /></span> Refresh
            </button>
          </div>
        {/if}

        {#if isMonitored && wifiSubTab === 'guest'}
          {#if loadingGuest}
            <div class="skel" style="height:140px"></div>
          {:else if !guestState || !guestState.guests.length}
            <div class="panel" style="box-shadow:none">
              <div class="panel-h"><h2>Guest Wi-Fi</h2><span class="statechip st-paused">Not set up</span></div>
              <div class="panel-b">
                <p class="hint" style="margin:0 0 12px">Set up an isolated Guest Wi-Fi network on {beaconLabel} with its own subnet, DHCP pool, and firewall zone.</p>
                <div class="form-row">
                  <label class="lbl" for="ap-g-new-ssid">Guest SSID</label>
                  <div class="ctl"><input id="ap-g-new-ssid" type="text" bind:value={newGuestSsid} style="width:min(320px,100%)" disabled={$session.readOnly} /></div>
                </div>
                <div class="form-row">
                  <label class="lbl" for="ap-g-new-enc">Security</label>
                  <div class="ctl">
                    <select id="ap-g-new-enc" bind:value={newGuestEnc} disabled={$session.readOnly}>
                      {#each bandEncOptions('24', newGuestEnc) as o}<option value={o.v}>{o.label}</option>{/each}
                    </select>
                  </div>
                </div>
                {#if newGuestEnc !== 'none' && newGuestEnc !== 'owe'}
                  <div class="form-row">
                    <div class="lbl">Password<small>Leave blank to auto-generate</small></div>
                    <div class="ctl"><PasswordInput id="ap-g-new-key" bind:value={newGuestKey} placeholder="Auto-generated strong password" policy={true} style="width:min(320px,100%)" disabled={!!$session.readOnly} /></div>
                  </div>
                {/if}
                <div class="form-actions">
                  <button class="btn primary" type="button" disabled={creatingGuest || $session.readOnly} on:click={createBeaconGuest}>
                    {creatingGuest ? 'Creating…' : 'Set up Guest Wi-Fi'}
                  </button>
                </div>
              </div>
            </div>
          {:else}
            <div class="panel" style="box-shadow:none;margin-bottom:14px">
              <div class="panel-h" style="flex-wrap:wrap;gap:8px">
                <h2>Guest Subnet &amp; Quick Switch</h2>
                <div style="display:flex;gap:8px;margin-left:auto;flex-wrap:wrap">
                  <button class="btn sm" type="button" disabled={guestBusyAll || $session.readOnly} on:click={() => toggleAllBeaconGuests(true)}>Enable all</button>
                  <button class="btn sm" type="button" disabled={guestBusyAll || $session.readOnly} on:click={() => toggleAllBeaconGuests(false)}>Disable all</button>
                </div>
              </div>
              <div class="panel-b">
                <div class="form-row" style="border:0">
                  <div class="lbl">Guest IPv4 subnet<small>Isolated from LAN ({guestState.subnetIp}/{guestState.netmask})</small></div>
                  <div class="ctl" style="gap:8px;flex-wrap:wrap">
                    <span class="mono">{guestState.subnetIp}</span>
                    {#if guestState.subnetClash}
                      <span class="statechip st-crit">Overlaps {guestState.subnetClash}</span>
                      <button class="btn sm primary" type="button" disabled={$session.readOnly} on:click={renumberBeaconGuest}>Auto-fix subnet ({guestState.suggestedFreeIp})</button>
                    {:else}
                      <span class="statechip st-ok">No subnet conflict</span>
                    {/if}
                  </div>
                </div>
              </div>
            </div>
            {#each guestState.guests as g (g.ifaceId)}
              <div class="panel" style="box-shadow:none;margin-bottom:14px">
                <div class="panel-h">
                  <h2>{g.bandLabel} Guest <span class="sub mono">{g.ifaceId}</span></h2>
                  <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
                    <span class="statechip {g.disabled ? 'st-paused' : 'st-ok'}">{g.disabled ? 'Off' : 'On'}</span>
                    <label class="toggle" aria-label="Enable {g.bandLabel} Guest">
                      <input type="checkbox" checked={!g.disabled} disabled={$session.readOnly} on:change={(e) => { g.disabled = !e.currentTarget.checked; guestState = guestState; }} />
                      <span class="track"></span><span class="knob"></span>
                    </label>
                  </div>
                </div>
                <div class="panel-b">
                  <div class="form-row">
                    <label class="lbl" for="ap-g-ssid-{g.ifaceId}">Network name (SSID)</label>
                    <div class="ctl"><input id="ap-g-ssid-{g.ifaceId}" type="text" bind:value={g.ssid} style="width:min(320px,100%)" disabled={$session.readOnly} /></div>
                  </div>
                  <div class="form-row">
                    <label class="lbl" for="ap-g-enc-{g.ifaceId}">Security</label>
                    <div class="ctl">
                      <select id="ap-g-enc-{g.ifaceId}" bind:value={g.encryption} disabled={$session.readOnly}>
                        {#each bandEncOptions(g.band, g.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
                      </select>
                    </div>
                  </div>
                  {#if g.encryption !== 'none' && g.encryption !== 'owe'}
                    <div class="form-row">
                      <div class="lbl">Password</div>
                      <div class="ctl"><PasswordInput id="ap-g-key-{g.ifaceId}" bind:value={g.key} policy={true} style="width:min(320px,100%)" disabled={!!$session.readOnly} /></div>
                    </div>
                  {/if}
                  <div class="form-row" style="border:0">
                    <div class="lbl">Client isolation</div>
                    <div class="ctl"><label class="followlbl"><input type="checkbox" bind:checked={g.isolate} disabled={$session.readOnly} /> Prevent guests from seeing each other</label></div>
                  </div>
                  {#if !$session.readOnly}
                    <div class="form-actions">
                      <button class="btn primary" type="button" disabled={savingGuestId === g.ifaceId} on:click={() => saveBeaconGuest(g)}>
                        {savingGuestId === g.ifaceId ? 'Applying…' : 'Apply Guest Wi-Fi'}
                      </button>
                    </div>
                  {/if}
                </div>
              </div>
            {/each}
          {/if}

        {:else if isMonitored && wifiSubTab === 'iot'}
          {#if loadingIot}
            <div class="skel" style="height:140px"></div>
          {:else if !iotSnap || !iotSnap.nets.length || iotShowCreate}
            <div class="panel" style="box-shadow:none">
              <div class="panel-h"><h2>IoT Wi-Fi</h2><span class="statechip st-paused">Not set up</span></div>
              <div class="panel-b">
                <p class="hint" style="margin:0 0 12px">Create a dedicated 2.4 GHz (plus optional 5 GHz) isolated IoT network for smart-home devices on {beaconLabel}.</p>
                <div class="form-row">
                  <label class="lbl" for="ap-iot-new-ssid">IoT SSID</label>
                  <div class="ctl"><input id="ap-iot-new-ssid" type="text" bind:value={iotCreateSsid} style="width:min(320px,100%)" disabled={$session.readOnly} /></div>
                </div>
                <div class="form-row">
                  <label class="lbl" for="ap-iot-new-enc">Security</label>
                  <div class="ctl">
                    <select id="ap-iot-new-enc" bind:value={iotCreateEnc} disabled={$session.readOnly}>
                      {#each bandEncOptions('24', iotCreateEnc) as o}<option value={o.v}>{o.label}</option>{/each}
                    </select>
                  </div>
                </div>
                {#if iotCreateEnc !== 'none' && iotCreateEnc !== 'owe'}
                  <div class="form-row">
                    <div class="lbl">Password<small>Leave blank to auto-generate</small></div>
                    <div class="ctl"><PasswordInput id="ap-iot-new-key" bind:value={iotCreateKey} placeholder="Auto-generated strong password" policy={true} style="width:min(320px,100%)" disabled={!!$session.readOnly} /></div>
                  </div>
                {/if}
                <div class="form-row" style="border:0">
                  <div class="lbl">Bands &amp; policy</div>
                  <div class="ctl" style="display:grid;gap:6px">
                    <label class="followlbl"><input type="checkbox" bind:checked={iotCreate5g} disabled={$session.readOnly} /> Also broadcast on 5 GHz</label>
                    <label class="followlbl"><input type="checkbox" bind:checked={iotAllowWan} disabled={$session.readOnly} /> Allow IoT devices to reach the Internet (WAN)</label>
                    <label class="followlbl"><input type="checkbox" bind:checked={iotAllowLanToIot} disabled={$session.readOnly} /> Allow LAN to reach IoT devices (blocked in reverse)</label>
                  </div>
                </div>
                <div class="form-actions">
                  <button class="btn primary" type="button" disabled={creatingIot || $session.readOnly} on:click={createBeaconIot}>
                    {creatingIot ? 'Creating…' : 'Set up IoT Wi-Fi'}
                  </button>
                </div>
              </div>
            </div>
          {:else}
            <div class="panel" style="box-shadow:none;margin-bottom:14px">
              <div class="panel-h" style="flex-wrap:wrap;gap:8px">
                <h2>IoT Subnet &amp; Isolation Policy</h2>
                <div style="display:flex;gap:8px;margin-left:auto;flex-wrap:wrap">
                  <button class="btn sm" type="button" disabled={iotBusyAll || $session.readOnly} on:click={() => toggleAllBeaconIot(true)}>Enable all</button>
                  <button class="btn sm" type="button" disabled={iotBusyAll || $session.readOnly} on:click={() => toggleAllBeaconIot(false)}>Disable all</button>
                  {#if iotSnap.hasMissing5gRadio && iotSnap.missing5gDeviceId}
                    <button class="btn sm" type="button" disabled={$session.readOnly} on:click={() => addBeaconIot5g(iotSnap?.missing5gDeviceId || '')}>+ Enable 5 GHz IoT</button>
                  {/if}
                </div>
              </div>
              <div class="panel-b">
                <div class="form-row">
                  <div class="lbl">IoT IPv4 subnet</div>
                  <div class="ctl" style="gap:8px;flex-wrap:wrap">
                    <span class="mono">{iotSnap.policy.subnetIp}/{iotSnap.policy.netmask}</span>
                    {#if iotSnap.policy.subnetClash}
                      <span class="statechip st-crit">Overlaps {iotSnap.policy.subnetClash}</span>
                      <button class="btn sm primary" type="button" disabled={$session.readOnly} on:click={renumberBeaconIot}>Auto-fix subnet ({iotSnap.policy.suggestedFreeIp})</button>
                    {:else}
                      <span class="statechip st-ok">No subnet conflict</span>
                    {/if}
                  </div>
                </div>
                <div class="form-row" style="border:0">
                  <div class="lbl">Firewall rules</div>
                  <div class="ctl" style="display:grid;gap:6px">
                    <label class="followlbl"><input type="checkbox" bind:checked={iotAllowWan} disabled={$session.readOnly} /> Allow Internet (IoT → WAN)</label>
                    <label class="followlbl"><input type="checkbox" bind:checked={iotAllowLanToIot} disabled={$session.readOnly} /> Allow LAN → IoT control</label>
                  </div>
                </div>
                {#if !$session.readOnly}
                  <div class="form-actions">
                    <button class="btn sm primary" type="button" disabled={savingIotPolicy} on:click={saveBeaconIotPolicy}>
                      {savingIotPolicy ? 'Saving…' : 'Save IoT Policy'}
                    </button>
                  </div>
                {/if}
              </div>
            </div>
            {#each iotSnap.nets as n (n.ifaceId)}
              <div class="panel" style="box-shadow:none;margin-bottom:14px">
                <div class="panel-h">
                  <h2>{n.bandLabel} IoT <span class="sub mono">{n.ifaceId}</span></h2>
                  <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
                    <span class="statechip {n.disabled ? 'st-paused' : 'st-ok'}">{n.disabled ? 'Off' : 'On'}</span>
                    <label class="toggle" aria-label="Enable {n.bandLabel} IoT">
                      <input type="checkbox" checked={!n.disabled} disabled={$session.readOnly} on:change={(e) => { n.disabled = !e.currentTarget.checked; iotSnap = iotSnap; }} />
                      <span class="track"></span><span class="knob"></span>
                    </label>
                  </div>
                </div>
                <div class="panel-b">
                  <div class="form-row">
                    <label class="lbl" for="ap-iot-ssid-{n.ifaceId}">Network name (SSID)</label>
                    <div class="ctl"><input id="ap-iot-ssid-{n.ifaceId}" type="text" bind:value={n.ssid} style="width:min(320px,100%)" disabled={$session.readOnly} /></div>
                  </div>
                  <div class="form-row">
                    <label class="lbl" for="ap-iot-enc-{n.ifaceId}">Security</label>
                    <div class="ctl">
                      <select id="ap-iot-enc-{n.ifaceId}" bind:value={n.encryption} disabled={$session.readOnly}>
                        {#each bandEncOptions(n.band, n.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
                      </select>
                    </div>
                  </div>
                  {#if n.encryption !== 'none' && n.encryption !== 'owe'}
                    <div class="form-row">
                      <div class="lbl">Password</div>
                      <div class="ctl"><PasswordInput id="ap-iot-key-{n.ifaceId}" bind:value={n.key} policy={true} style="width:min(320px,100%)" disabled={!!$session.readOnly} /></div>
                    </div>
                  {/if}
                  <div class="form-row" style="border:0">
                    <div class="lbl">Client isolation</div>
                    <div class="ctl"><label class="followlbl"><input type="checkbox" bind:checked={n.isolate} disabled={$session.readOnly} /> Isolate IoT devices from one another</label></div>
                  </div>
                  {#if !$session.readOnly}
                    <div class="form-actions">
                      <button class="btn primary" type="button" disabled={savingIotId === n.ifaceId} on:click={() => saveBeaconIotWifi(n)}>
                        {savingIotId === n.ifaceId ? 'Applying…' : 'Apply IoT Wi-Fi'}
                      </button>
                    </div>
                  {/if}
                </div>
              </div>
            {/each}
          {/if}

        {:else if loadingWifi}
          <div class="skel" style="height:140px"></div>
        {:else if !radios.length}
          <p class="hint">No wireless radios reported by this beacon.</p>
        {:else}
          <div class="seg" role="tablist" aria-label="Wireless bands" style="margin-bottom:16px">
            {#each radios as rr, idx}
              <button
                type="button"
                class:active={mainBandMode !== 'all' && selectedRadio === idx}
                on:click={() => { mainBandMode = idx; selectedRadio = idx; selectedSsid = 0; showAddPerBand = false; }}
              >{rr.bandLabel}</button>
            {/each}
            {#if isMonitored && radios.length > 1}
              <button type="button" class:active={mainBandMode === 'all'} on:click={() => { mainBandMode = 'all'; showAddPerBand = false; }}>
                All Bands
              </button>
            {/if}
          </div>

          {#if isMonitored && mainBandMode === 'all'}
            <div class="panel" style="box-shadow:none;margin-bottom:14px">
              <div class="panel-h">
                <h2>Add Unified Wi-Fi (All Bands)</h2>
                <span class="sub">{radios.map((rr) => rr.bandLabel).join(' + ')}</span>
              </div>
              <div class="panel-b">
                <p class="hint" style="margin:0 0 12px">
                  Add a new Wi-Fi network broadcast simultaneously across {radios.map((rr) => rr.bandLabel).join(', ')}. Existing per-band SSIDs stay untouched.
                </p>
                <div class="form-row">
                  <label class="lbl" for="ap-all-ssid">Network name (SSID)</label>
                  <div class="ctl"><input id="ap-all-ssid" type="text" bind:value={allSsidNew} placeholder="e.g. Home-WiFi" style="width:min(320px,100%)" disabled={$session.readOnly} /></div>
                </div>
                <div class="form-row">
                  <label class="lbl" for="ap-all-enc">Security</label>
                  <div class="ctl">
                    <select id="ap-all-enc" bind:value={allEncNew} disabled={$session.readOnly}>
                      {#each ENC_OPTIONS as o}<option value={o.v}>{o.label}</option>{/each}
                    </select>
                  </div>
                </div>
                {#if allEncNew !== 'none' && allEncNew !== 'owe'}
                  <div class="form-row" style="border:0">
                    <div class="lbl">Password</div>
                    <div class="ctl"><PasswordInput id="ap-all-key" bind:value={allKeyNew} placeholder="Minimum 12 characters" policy={true} style="width:min(320px,100%)" disabled={!!$session.readOnly} /></div>
                  </div>
                {/if}
                {#if !$session.readOnly}
                  <div class="form-actions">
                    <button class="btn primary" type="button" disabled={savingWifi || !allSsidNew.trim()} on:click={createSharedBeaconSsid}>
                      {savingWifi ? 'Creating…' : 'Create on all bands'}
                    </button>
                  </div>
                {/if}
              </div>
            </div>

            {#if sharedSsids.length}
              <div class="panel" style="box-shadow:none">
                <div class="panel-h"><h2>Active on All Bands <span class="cnt-pill">{sharedSsids.length}</span></h2></div>
                <div class="panel-b" style="display:grid;gap:10px">
                  {#each sharedSsids as sh (sh.ssid)}
                    {#if editSharedOrig === sh.ssid}
                      <div class="mcard" style="display:grid;gap:10px">
                        <div class="form-row" style="padding:4px 0">
                          <label class="lbl" for="ap-es-ssid">Network name (SSID)</label>
                          <div class="ctl"><input id="ap-es-ssid" type="text" bind:value={editSharedSsid} style="width:min(300px,100%)" disabled={$session.readOnly} /></div>
                        </div>
                        <div class="form-row" style="padding:4px 0">
                          <label class="lbl" for="ap-es-enc">Security</label>
                          <div class="ctl">
                            <select id="ap-es-enc" bind:value={editSharedEnc} disabled={$session.readOnly}>
                              {#each ENC_OPTIONS as o}<option value={o.v}>{o.label}</option>{/each}
                            </select>
                          </div>
                        </div>
                        {#if editSharedEnc !== 'none' && editSharedEnc !== 'owe'}
                          <div class="form-row" style="padding:4px 0;border:0">
                            <div class="lbl">Password</div>
                            <div class="ctl"><PasswordInput id="ap-es-key" bind:value={editSharedKey} policy={true} style="width:min(300px,100%)" disabled={!!$session.readOnly} /></div>
                          </div>
                        {/if}
                        <div style="display:flex;justify-content:flex-end;gap:8px">
                          <button class="btn sm" type="button" on:click={() => (editSharedOrig = '')}>Cancel</button>
                          <button class="btn sm primary" type="button" disabled={savingWifi} on:click={saveEditSharedBeaconSsid}>Save across all bands</button>
                        </div>
                      </div>
                    {:else}
                      <div class="devrow2" style="cursor:default">
                        <span class="ic"><Icon name="i-wifi" size={18} /></span>
                        <span class="dn">
                          <b>{sh.ssid}</b>
                          <small class="mono">{sh.encryption} · {radios.map((r) => r.bandLabel).join(' + ')}</small>
                        </span>
                        {#if !$session.readOnly}
                          <button class="btn sm" type="button" disabled={savingWifi} on:click={() => startEditSharedBeaconSsid(sh)}>Edit</button>
                          <button class="btn sm danger" type="button" disabled={savingWifi} on:click={() => removeSharedBeaconSsid(sh.ssid)}>Remove</button>
                        {/if}
                      </div>
                    {/if}
                  {/each}
                </div>
              </div>
            {:else}
              <p class="hint">No SSIDs are shared across every band yet. Create one above to broadcast seamlessly on all radios.</p>
            {/if}
          {:else}
            {@const rr = radios[selectedRadio]!}<!-- radios is non-empty here and selectedRadio is clamped on load -->
            {@const rMode = wifiModeFromHtmode(rr.htmode)}
            <div class="panel" style="box-shadow:none">
              <div class="panel-h" style="flex-wrap:wrap">
                <div style="display:flex;align-items:center;gap:10px">
                  <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true"><Icon name="i-wifi" size={17} /></span>
                  <h2>{rr.bandLabel} — Wireless Settings <span class="cnt-pill">{rr.ssids.length}</span></h2>
                </div>
                <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
                  <span class="statechip {rr.disabled ? 'st-paused' : 'st-ok'}">{rr.disabled ? 'Radio Off' : 'Radio On'}</span>
                  <label class="toggle" aria-label="Enable {rr.bandLabel} radio">
                    <input type="checkbox" checked={!rr.disabled} disabled={$session.readOnly} on:change={(e) => { radios[selectedRadio]!.disabled = !e.currentTarget.checked; radios = radios; }} />
                    <span class="track"></span><span class="knob"></span>
                  </label>
                </div>
              </div>
              <div class="panel-b">
                {#if isMonitored && showAddPerBand}
                  <div class="mcard" style="margin-bottom:14px;display:grid;gap:8px">
                    <div class="form-row" style="padding:4px 0">
                      <label class="lbl" for="ap-pb-ssid">New {rr.bandLabel} SSID</label>
                      <div class="ctl"><input id="ap-pb-ssid" type="text" bind:value={perBandNewSsid} placeholder="e.g. Home-{rr.bandLabel}" style="width:min(300px,100%)" /></div>
                    </div>
                    <div class="form-row" style="padding:4px 0">
                      <label class="lbl" for="ap-pb-enc">Security</label>
                      <div class="ctl">
                        <select id="ap-pb-enc" bind:value={perBandNewEnc}>
                          {#each bandEncOptions(rr.band, perBandNewEnc) as o}<option value={o.v}>{o.label}</option>{/each}
                        </select>
                      </div>
                    </div>
                    {#if perBandNewEnc !== 'none' && perBandNewEnc !== 'owe'}
                      <div class="form-row" style="padding:4px 0">
                        <div class="lbl">Password</div>
                        <div class="ctl"><PasswordInput id="ap-pb-key" bind:value={perBandNewKey} policy={true} style="width:min(300px,100%)" /></div>
                      </div>
                    {/if}
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                      <label class="followlbl"><input type="checkbox" bind:checked={perBandNewIso} /> Client isolation</label>
                      <div style="display:flex;gap:8px">
                        <button class="btn sm" type="button" on:click={() => (showAddPerBand = false)}>Cancel</button>
                        <button class="btn sm primary" type="button" disabled={savingWifi || !perBandNewSsid.trim()} on:click={() => addPerBandBeaconSsid(rr)}>Create SSID</button>
                      </div>
                    </div>
                  </div>
                {/if}
                {#if isMonitored && rr.ssids.length}
                  {@const ss = rr.ssids[selectedSsid]}
                  <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line-soft)">
                    <!-- Same layout as Main Wi-Fi: network tabs + "Add SSID" here, Delete in the footer. -->
                    <div class="ssid-subtabs-wrap" style="margin-bottom:6px">
                      <div class="seg" role="tablist" aria-label="Wi-Fi networks (SSIDs)" style="margin:0">
                        {#each rr.ssids as ssItem, sIdx}
                          <button type="button" role="tab" aria-selected={selectedSsid === sIdx} class:active={selectedSsid === sIdx} on:click={() => (selectedSsid = sIdx)}>{ssItem.ssid || `Network ${sIdx + 1}`}</button>
                        {/each}
                      </div>
                      {#if !$session.readOnly}
                        <button class="btn sm" type="button" on:click={() => (showAddPerBand = !showAddPerBand)}>{showAddPerBand ? 'Close' : '+ Add SSID'}</button>
                      {/if}
                    </div>
                    {#if ss}
                      {@const st = pwStrength(ss.key)}
                      <div class="form-row">
                        <label class="lbl" for="ap-ssid">Network name (SSID)<Help text="The Wi-Fi name devices see when scanning (1–32 bytes)." /></label>
                        <div class="ctl"><input id="ap-ssid" type="text" bind:value={ss.ssid} style="width:min(320px,100%);min-width:0" disabled={$session.readOnly} /></div>
                      </div>
                      <IpDhcpRow network={ss.network || 'lan'} info={netRanges[ss.network || 'lan']} />
                      <div class="form-row">
                        <div class="lbl">SSID status &amp; visibility</div>
                        <div class="ctl ssid-toggles">
                          <div class="ssid-toggle-item">
                            <span>Enable this SSID</span>
                            <label class="toggle"><input type="checkbox" aria-label="Enable this SSID" checked={!ss.disabled} disabled={$session.readOnly} on:change={(e) => { ss.disabled = !e.currentTarget.checked; radios = radios; }} /><span class="track"></span><span class="knob"></span></label>
                          </div>
                          <div class="ssid-toggle-item">
                            <span>Hide SSID <Help text="Stops the name being broadcast, so devices must type it to join. Minor privacy only — not real security." /></span>
                            <label class="toggle"><input type="checkbox" aria-label="Hide SSID" bind:checked={ss.hidden} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label>
                          </div>
                        </div>
                      </div>
                      <div class="form-row">
                        <label class="lbl" for="ap-enc">Security<Help text="WPA3 is strongest; WPA2/WPA3 keeps older devices working." /></label>
                        <div class="ctl">
                          <select id="ap-enc" bind:value={ss.encryption} disabled={$session.readOnly}>
                            {#each bandEncOptions(rr.band, ss.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
                          </select>
                        </div>
                      </div>
                      {#if ss.encryption !== 'none' && ss.encryption !== 'owe'}
                        <div class="form-row">
                          <div class="lbl">
                            Password<Help text="Use at least 12 characters for a strong network." />
                            {#if ss.key}<span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span>{/if}
                          </div>
                          <div class="ctl"><PasswordInput id="ap-key" bind:value={ss.key} policy={true} style="width:min(320px,100%);min-width:0" disabled={!!$session.readOnly} /></div>
                        </div>
                      {/if}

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

                <details class="adv" style="margin-top:10px">
                  <summary>Advanced radio &amp; access settings</summary>
                  <div class="advb">
                    {#if isMonitored && rr.ssids[selectedSsid]}
                      <div class="form-row">
                        <div class="lbl">Client isolation<Help text="Blocks wireless devices on this SSID from reaching each other." /></div>
                        <div class="ctl"><label class="toggle"><input type="checkbox" aria-label="Client isolation" bind:checked={rr.ssids[selectedSsid]!.isolate} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div>
                      </div>
                    {/if}
                    <div class="form-row">
                      <div class="lbl">
                        Country / region
                        {#if !isMonitored}
                          <span class="statechip st-ok" style="margin-left:6px">Managed by Gateway</span>
                        {/if}
                      </div>
                      <div class="ctl">
                        <select bind:value={radios[selectedRadio]!.country} disabled={$session.readOnly || !isMonitored}>
                          <option value="">Driver default</option>
                          {#each countries as c}<option value={c.code}>{c.code} — {c.name}</option>{/each}
                        </select>
                      </div>
                    </div>
                    <div class="form-row" style="border:0">
                      <label class="lbl" for="ap-wifi-tx">Transmit power (dBm)<small>{txpowerRangeHint(rr)}</small></label>
                      <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
                        {#if rr.txpowerOptions?.length}
                          <select id="ap-wifi-tx" bind:value={radios[selectedRadio]!.txpower} disabled={$session.readOnly}>
                            <option value="">Driver default (auto / max)</option>
                            {#each rr.txpowerOptions as tp}
                              <option value={String(tp.dbm)}>{tp.dbm} dBm ({tp.mw} mW){tp.active ? ' · active' : ''}</option>
                            {/each}
                            {#if rr.txpower && !rr.txpowerOptions.some((o) => String(o.dbm) === rr.txpower)}
                              <option value={rr.txpower}>{rr.txpower} dBm (saved)</option>
                            {/if}
                          </select>
                        {:else}
                          <input id="ap-wifi-tx" type="text" class="mono" bind:value={radios[selectedRadio]!.txpower} placeholder="Auto" style="width:140px" disabled={$session.readOnly} />
                        {/if}
                      </div>
                    </div>
                  </div>
                </details>

                <!-- Same footer as Main Wi-Fi: Share QR + Delete SSID left, Revert + Apply right. -->
                <div class="form-actions wifi-foot">
                  {#if rr.ssids[selectedSsid]}
                    <div class="wifi-foot-left">
                      <button class="btn" type="button" on:click={() => (qrSsid = rr.ssids[selectedSsid] ?? null)}><Icon name="i-qr" size={14} /> Share QR</button>
                      {#if isMonitored && !$session.readOnly}
                        <button class="btn danger" type="button" disabled={savingWifi} on:click={() => deletePerBandBeaconSsid(rr.ssids[selectedSsid]!)}>Delete SSID</button>
                      {/if}
                    </div>
                  {/if}
                  {#if !$session.readOnly}
                    <div class="wifi-foot-right">
                      <button class="btn" type="button" disabled={!radioDirty(rr, radioOrigs[selectedRadio]) || savingWifi} on:click={() => revertRadio(selectedRadio)}>Revert</button>
                      <button class="btn primary" type="button" disabled={!radioDirty(rr, radioOrigs[selectedRadio]) || savingWifi} on:click={() => saveRadioTuning(rr, selectedRadio)}>
                        {savingWifi ? 'Applying…' : 'Apply'}
                      </button>
                    </div>
                  {/if}
                </div>
              </div>
            </div>
          {/if}
        {/if}

      {:else if tab === 'network' && isMonitored}
        {#if loadingNet}
          <div class="skel" style="height:100px"></div>
        {:else}
          {#if lanCfg}
            <h3 style="margin:0 0 8px;font-size:14px">LAN Address &amp; DHCP</h3>
            <div class="form-row">
              <label class="lbl" for="ap-lan-ip">Router address</label>
              <div class="ctl"><input id="ap-lan-ip" type="text" class="mono" bind:value={lanCfg.ipaddr} disabled={$session.readOnly} /></div>
            </div>
            <div class="form-row">
              <label class="lbl" for="ap-lan-mask">Subnet mask</label>
              <div class="ctl"><input id="ap-lan-mask" type="text" class="mono" bind:value={lanCfg.netmask} disabled={$session.readOnly} /></div>
            </div>
            <div style="display:flex;justify-content:flex-end;margin:10px 0 16px">
              <button class="btn primary" type="button" disabled={savingNet || $session.readOnly} on:click={saveBeaconLan}>
                {savingNet ? 'Applying…' : 'Apply'}
              </button>
            </div>
          {/if}
          {#if wanCfg}
            <div class="form-row" style="border:0">
              <div class="lbl">Connection type<small class="mono">{wanCfg.proto}</small></div>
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
          {#if fwBoot === 'disabled'}
            <div class="caution" role="status" style="margin-bottom:12px">
              The firewall is turned off on {beaconLabel} (it does not start with the router): it works as an access
              point, so the Gateway's firewall protects its devices. The zones and settings below only take effect if
              the firewall is turned on.
            </div>
          {/if}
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
            <div class="form-row" style="display:block">
              <div class="lbl" style="margin-bottom:8px">Firewall Zones</div>
              <div style="overflow-x:auto">
                <table class="clients">
                  <thead><tr><th>Zone</th><th>Incoming</th><th>Outgoing</th><th>Forward</th></tr></thead>
                  <tbody>
                    {#each fwZones as z}
                      <tr><td><b>{z.name}</b></td><td class="mono">{z.input}</td><td class="mono">{z.output}</td><td class="mono">{z.forward}</td></tr>
                    {/each}
                  </tbody>
                </table>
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
                <div style="font-size:15px;font-weight:700">Firmware · {swFw?.firmware ?? board?.firmware ?? 'OpenWrt'}</div>
                <div class="hint mono">{swFw?.target ?? ''} · {swFw?.kernel ?? ''}{swFreeKb !== null ? ` · ${(swFreeKb / 1024).toFixed(1)} MB free storage` : ''}</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <button class="btn sm" type="button" disabled={swLoading} on:click={loadSoftwareTab}>
                <span class="spin-ic" class:spinning={swLoading}><Icon name="i-refresh" size={14} /></span> Refresh
              </button>
              {#if swList?.pm && !$session.readOnly}
                <button class="btn sm" type="button" on:click={doFeedUpdate} disabled={swBusy}>
                  <Icon name="i-refresh" size={14} /> Refresh package feed ({swList.pm})
                </button>
              {/if}
            </div>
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
              {:else if updChecking && !updCheck}
                <div style="display:flex;align-items:center;gap:10px">
                  <span class="spin" style="border-color:var(--line);border-top-color:var(--accent)"></span>
                  <span class="hint">Checking package feed for Flux updates…</span>
                </div>
              {:else if updCheck?.problem}
                <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
                  <div class="caution" style="margin:0;flex:1;min-width:220px">
                    <Icon name="i-pkg" size={20} />
                    <div>
                      <div>{updCheck.problem}</div>
                      {#if isMonitored}
                        <div class="hint" style="margin-top:4px">On a Monitored AP, verify its WAN port has Internet access or set LAN Gateway &amp; DNS to your Gateway address ({gatewayIp || '192.168.1.1'}) under <b>LAN &amp; WAN</b>.</div>
                      {/if}
                    </div>
                  </div>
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
              {#each featureAppsFor(!isMonitored) as a}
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
                  >{savingAdmin ? 'Applying…' : 'Apply'}</button>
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
                Changes the <span class="mono">root</span> Web UI &amp; SSH password on {beaconLabel}. Keeping it identical to your Gateway password enables automatic seamless sign-in across your mesh.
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
          <div class="logbox" style="max-height:240px;overflow:auto;font-family:var(--font-mono);font-size:12px;padding:10px;border:1px solid var(--line);border-radius:10px">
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
    { what: `LuCI on ${beaconLabel} (open it there to verify)`, luci: `${luciUrl()}` },
    ...TAB_LUCI[tab],
    { what: 'Beacon mesh role & profile revision', luci: 'Flux → Beacons · flux.ap relay', config: '/etc/config/flux' }
  ]}
/>

<Modal
  open={rebootModal}
  title={`Reboot ${beaconLabel}?`}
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
    ? `Configure ${beaconLabel} as a Wired Access Point (DHCP off, firewall off) and push all Gateway Main LAN Wi-Fi SSIDs, security, country, and 802.11r roaming.`
    : `${beaconLabel} will stop following Gateway Wi-Fi syncs and return to independent Wi-Fi management.`}
  confirmLabel={switchingMode ? 'Switching…' : (isMonitored ? 'Adopt & Sync Wi-Fi' : 'Switch to Monitored AP')}
  confirmDisabled={modeLoading}
  busy={switchingMode}
  onConfirm={doToggleBeaconMode}
  onCancel={() => (modeModal = false)}
>
  {#if !isMonitored}
    <label class="followlbl" style="margin-bottom:6px">
      <input type="checkbox" bind:checked={modeRestoreSnapshot} />
      <span>{LEAVE_NETWORK.restoreLabel}</span>
    </label>
    <p class="hint" style="margin:0 0 12px">{LEAVE_NETWORK.restoreHint}</p>
  {:else if modeLoading}
    <div class="skel" style="height:80px;margin-bottom:10px"></div>
  {:else if modeApState && modeApState.currentMode !== 'wired_ap'}
    <div style="display:grid;gap:10px;margin-bottom:12px">
      <div class="form-row" style="padding:6px 0">
        <label class="lbl" for="mode-ap-ip">Router address</label>
        <div class="ctl"><input id="mode-ap-ip" type="text" class="mono" bind:value={modeApIp} /></div>
      </div>
      <div class="form-row" style="padding:6px 0">
        <label class="lbl" for="mode-ap-gw">Gateway address &amp; DNS</label>
        <div class="ctl"><input id="mode-ap-gw" type="text" class="mono" bind:value={modeApGw} /></div>
      </div>
      {#if modeApState.canBridgeWanPort}
        <label class="followlbl"><input type="checkbox" bind:checked={modeIncludeWanPort} /> Bridge WAN port into LAN (makes every Ethernet port usable)</label>
      {/if}
      <label class="followlbl"><input type="checkbox" bind:checked={modeDisableServices} /> Disable router DHCP server &amp; firewall (standard Wired AP mode)</label>
    </div>
  {/if}
</Modal>

<Modal
  open={confirmSelfUpdateModal}
  title={`Check and update Flux on ${beaconLabel}?`}
  message="Flux will check the feed for the latest release and install it on this beacon. Your router settings stay untouched."
  confirmLabel="Check and Update"
  busy={updApplying}
  onCancel={() => (confirmSelfUpdateModal = false)}
  onConfirm={doBeaconSelfUpdate}
/>

<Modal
  open={!!removePkgTarget}
  title="Remove package?"
  message={`Remove "${removePkgTarget}" from ${beaconLabel}?`}
  confirmLabel="Remove"
  danger={true}
  busy={swBusy}
  onCancel={() => (removePkgTarget = '')}
  onConfirm={() => doRemovePkg(removePkgTarget)}
/>


<Modal open={!!qrSsid} title="Join Wi-Fi via QR Code" confirmLabel="Done" onConfirm={() => { qrSsid = null; }} onCancel={() => { qrSsid = null; }}>
  {#if qrSsid}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(qrSsid.ssid, qrSsid.key, qrSsid.encryption, qrSsid.hidden)} label={`Wi-Fi QR code for ${qrSsid.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{qrSsid.ssid}</div>
      <div class="hint">Point a phone camera at this code to connect automatically.</div>
    </div>
  {/if}
</Modal>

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
