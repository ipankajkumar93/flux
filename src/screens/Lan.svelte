<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import LanIpTab from '../components/lan/LanIpTab.svelte';
  import LanIfacesTab from '../components/lan/LanIfacesTab.svelte';
  import LanLeasesTab from '../components/lan/LanLeasesTab.svelte';
  import LanDnsTab from '../components/lan/LanDnsTab.svelte';
  import LanPortsRoutesTab from '../components/lan/LanPortsRoutesTab.svelte';
  import LanApplyConfirm from '../components/lan/LanApplyConfirm.svelte';
  import ManagedByGateway from '../components/ManagedByGateway.svelte';
  import { gatewayOnlyTabReason } from '../lib/nav';
  import { isAdoptedAp, refreshMeshMembership } from '../lib/meshMembership';
  import { loadSegmentsSnapshot, type SegmentsSnapshot } from '../lib/segments';
  import {
    saveLan,
    saveDnsCfg,
    noresolvFor,
    loadInterfaces,
    interfaceAction,
    splitDnsServers,
    type LanCfg,
    type DnsCfg,
    type LocalDomain,
    type LocalCname,
    type ActiveLease,
    type StaticRoute,
    type NetInterfaceStatus
  } from '../lib/lan';
  import { carriesManagementPath } from '../lib/mgmtGuard';
  import { t } from '../lib/i18n';
  import { reserveIp } from '../lib/devices';
  import { isIpv4, isNetmask, isDnsmasqServer, dhcpPoolBlock, dhcpOctetsToStartLimit } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';
  import {
    LAN_LUCI,
    ifaceActionGate,
    lanFormProblem,
    poolFromCfg,
    type DnsDrafts,
    type LanDiff,
    type LanTab,
    type RouteDraft
  } from '../lib/lanView';
  import { fetchLanPage, lanPreflight } from '../lib/lanRun';

  let tab = $state<LanTab>('ip');

  let cfg = $state<LanCfg | null>(null);
  let orig = $state('');
  let fromOctet = $state('100');
  let toOctet = $state('249');
  let origFromOctet = $state('100');
  let origToOctet = $state('249');
  /** The /24 block the pool was read in (a LAN wider than /24 may keep it outside the router's own). */
  let poolBlock = $state('');
  let poolCrossesBlock = $state(false);
  let dns = $state<DnsCfg | null>(null);
  let dnsServersTxt = $state('');
  let dnsUseIsp = $state(true);
  let dnsOrig = $state('');
  let domains = $state<LocalDomain[]>([]);
  let cnames = $state<LocalCname[]>([]);
  let leases = $state<ActiveLease[]>([]);
  let routes = $state<StaticRoute[]>([]);
  let ifaces = $state<NetInterfaceStatus[]>([]);
  let leaseQuery = $state('');
  // Read-only port map (VLAN editing lives in Network Segments, the one validated VLAN engine).
  let portSnap = $state<SegmentsSnapshot | null>(null);
  let portSnapLoading = $state(false);
  let portSnapErr = $state('');

  let lanConfirmOpen = $state(false);
  let lanConfirmWarnings = $state<string[]>([]);
  let lanConfirmDiffs = $state<LanDiff[]>([]);
  let stopIfaceTarget = $state('');

  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  let dnsDrafts = $state<DnsDrafts>({ domName: '', domIp: '', cnAlias: '', cnTarget: '' });
  let routeDraft = $state<RouteDraft>({ target: '', mask: DEFAULT_NETMASK, gateway: '', iface: 'lan' });

  async function loadPortSnap() {
    portSnapLoading = true;
    portSnapErr = '';
    try {
      portSnap = await loadSegmentsSnapshot();
    } catch {
      portSnapErr = 'Could not read the switch port layout from the router.';
    } finally {
      portSnapLoading = false;
    }
  }
  $effect(() => {
    if (tab === 'adv' && !portSnap && !portSnapLoading && !portSnapErr) void loadPortSnap();
  });

  async function load() {
    loading = true;
    try {
      const d = await fetchLanPage();
      cfg = d.lan;
      orig = JSON.stringify(d.lan);
      initPoolOctets(d.lan);
      dns = d.dns;
      dnsServersTxt = d.dns ? d.dns.servers.join(' ') : '';
      dnsUseIsp = !(d.dns && d.dns.servers.length);
      dnsOrig = JSON.stringify({ dns, dnsServersTxt, dnsUseIsp });
      domains = d.domains;
      cnames = d.cnames;
      leases = d.leases;
      routes = d.routes;
      ifaces = d.ifaces;
      const first = d.ifaces[0];
      if (first && !d.ifaces.some((i) => i.name === routeDraft.iface)) routeDraft.iface = first.name;
      error = '';
    } catch {
      error = tr('lan.couldNotReadTheLan', 'Could not read the LAN configuration.');
    } finally {
      loading = false;
    }
  }
  onMount(load);

  let lastValidPrefix = '192.168.1.';
  function initPoolOctets(l: LanCfg) {
    const p = poolFromCfg(l);
    fromOctet = origFromOctet = p.fromOctet;
    toOctet = origToOctet = p.toOctet;
    poolBlock = p.poolBlock;
    poolCrossesBlock = p.poolCrossesBlock;
    if (p.prefix) lastValidPrefix = p.prefix;
  }
  /** The pool prefix shown before the octet inputs: the last valid one while the address is being typed. */
  const poolPrefix = $derived.by(() => {
    const next =
      cfg && isIpv4(cfg.ipaddr) ? dhcpPoolBlock(cfg.ipaddr, isNetmask(cfg.netmask) ? cfg.netmask : 24, poolBlock) : '';
    if (next) lastValidPrefix = next;
    return lastValidPrefix;
  });

  const pool = $derived({ fromOctet, toOctet, poolBlock, poolCrossesBlock });
  const octetsChanged = $derived(fromOctet !== origFromOctet || toOctet !== origToOctet);
  const dirty = $derived(cfg ? JSON.stringify(cfg) !== orig || (cfg.dhcp && octetsChanged) : false);

  async function executeApplyLan(warnings: string[] = []): Promise<boolean> {
    if (!cfg) return false;
    const next = cfg;
    busy = true;
    const prev: LanCfg = orig ? (JSON.parse(orig) as LanCfg) : next;
    const ipChanged = prev.ipaddr.trim() !== next.ipaddr.trim();
    try {
      await saveLan(next);
      const snap = JSON.stringify(next);
      orig = snap;
      origFromOctet = fromOctet;
      origToOctet = toOctet;
      lanConfirmOpen = false;
      startRollbackConfirm('LAN settings', {
        timeout: 120,
        ...(ipChanged ? { newIp: next.ipaddr.trim() } : {}),
        warnings,
        configs: ['network', 'dhcp'],
        onKeep: () => {
          orig = snap;
          origFromOctet = fromOctet;
          origToOctet = toOctet;
          void load(); // show the confirmed state, not the form's copy of it (C-14)
          void refreshMeshMembership(true); // HW-57: a Monitored AP's own DHCP may have turned on/off
        },
        onRevert: load
      });
      return true;
    } catch (e: unknown) {
      toast((e instanceof Error && e.message) || 'Could not apply changes', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function applyLan(skipPrompt = false): Promise<boolean> {
    if (!cfg) return false;
    const bad = lanFormProblem(cfg, pool);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    const prev: LanCfg = orig ? (JSON.parse(orig) as LanCfg) : cfg;
    if (
      cfg.dhcp &&
      !poolCrossesBlock &&
      (octetsChanged || prev.ipaddr !== cfg.ipaddr || prev.netmask !== cfg.netmask)
    ) {
      const synced = dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolBlock);
      if (synced.ok) cfg = { ...cfg, start: synced.start, limit: synced.limit };
    }
    const { warnings, diffs } = await lanPreflight(prev, cfg);
    if (!skipPrompt && (warnings.length || diffs.length)) {
      lanConfirmWarnings = warnings;
      lanConfirmDiffs = diffs;
      lanConfirmOpen = true;
      return false;
    }
    return executeApplyLan(warnings);
  }

  async function runIfaceAction(name: string, action: 'up' | 'down' | 'restart', confirmedLosingAccess = false) {
    const iface = ifaces.find((i) => i.name === name);
    const path = iface ? carriesManagementPath(iface, location.hostname) : 'unknown';
    const gate = ifaceActionGate(path, action, confirmedLosingAccess);
    if (gate === 'blocked') {
      toast(t('iface.restartMgmtBlocked', { name }), 'error');
      return;
    }
    if (gate === 'confirm') {
      stopIfaceTarget = name;
      return;
    }
    busy = true;
    try {
      await interfaceAction(name, action, { confirmedLosingAccess });
      stopIfaceTarget = '';
      ifaces = await loadInterfaces().catch(() => ifaces);
      toast(tr('lan.interfaceUpdated', 'Interface "{name}" updated', { name }));
    } catch {
      toast(tr('lan.couldNotInterface', 'Could not {action} interface "{name}"', { action, name }), 'error');
    } finally {
      busy = false;
    }
  }

  async function makeStatic(l: ActiveLease) {
    busy = true;
    try {
      await reserveIp(l.mac, l.ip, l.hostname || l.mac, null);
      toast(tr('lan.fixedIpSaved', 'Fixed IP {ip} saved', { ip: l.ip }));
      await load();
    } catch {
      toast(tr('lan.couldNotSaveFixedIp', 'Could not save fixed IP'), 'error');
    } finally {
      busy = false;
    }
  }

  async function saveDns(): Promise<boolean> {
    if (!dns) return false;
    const servers = dnsUseIsp ? [] : splitDnsServers(dnsServersTxt);
    if (servers.some((s) => !isDnsmasqServer(s))) {
      toast(
        t('lan.dnsServerInvalid', {}, 'Upstream DNS entries must be an IP address, IP#port, or /domain/IP'),
        'error'
      );
      return false;
    }
    busy = true;
    try {
      await saveDnsCfg({ ...dns, servers, noresolv: noresolvFor(dnsUseIsp, servers, dns.noresolv) });
      toast(tr('lan.dnsSettingsSaved', 'DNS settings saved'));
      await load();
      return true;
    } catch {
      toast(tr('lan.couldNotSaveDnsSettings', 'Could not save DNS settings'), 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  function isLanDirty() {
    return !$session.readOnly && Boolean(cfg && orig && (JSON.stringify(cfg) !== orig || (cfg.dhcp && octetsChanged)));
  }
  function isDnsDirty() {
    return (
      !$session.readOnly && Boolean(dns && dnsOrig && JSON.stringify({ dns, dnsServersTxt, dnsUseIsp }) !== dnsOrig)
    );
  }
  const lanGuard: UnsavedGuard = {
    get label() {
      if (isDnsDirty() && !isLanDirty()) return 'DNS settings';
      return 'LAN settings';
    },
    isDirty: () => isLanDirty() || isDnsDirty(),
    save: async () => {
      if (isLanDirty() && !(await applyLan(true))) return false;
      if (isDnsDirty() && !(await saveDns())) return false;
      return true;
    },
    discard: () => {
      if (orig) {
        const saved = JSON.parse(orig) as LanCfg;
        cfg = saved;
        initPoolOctets(saved);
      }
      if (dnsOrig) {
        const snap = JSON.parse(dnsOrig) as { dns: DnsCfg | null; dnsServersTxt: string; dnsUseIsp: boolean };
        dns = snap.dns;
        dnsServersTxt = snap.dnsServersTxt;
        dnsUseIsp = snap.dnsUseIsp;
      }
    }
  };
  onDestroy(registerUnsavedGuard(lanGuard));
  function selectTab(next: LanTab) {
    if (tab === next) return;
    guardNavigation(() => {
      tab = next;
    }, [lanGuard]);
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('lan.yourHomeNetworkIpRange', 'Your home network IP range, active DHCP leases, local DNS names, VLANs, and routes.')}</p>
  </div>
</div>

<div class="seg" use:tabStrip role="tablist">
  <button class:active={tab === 'ip'} onclick={() => selectTab('ip')}>{tr('lan.ipDhcp', 'IP & DHCP')}</button>
  <button class:active={tab === 'ifaces'} onclick={() => selectTab('ifaces')}>{tr('lan.interfaces', 'Interfaces ({count})', { count: ifaces.length })}</button>
  <button class:active={tab === 'leases'} onclick={() => selectTab('leases')}>{tr('lan.activeLeases', 'Active Leases ({count})', { count: leases.length })}</button>
  <button class:active={tab === 'dns'} onclick={() => selectTab('dns')}>{tr('lan.dnsLocalNames', 'DNS & Local Names')}</button>
  <button class:active={tab === 'adv'} onclick={() => selectTab('adv')}>{tr('lan.portsRoutes', 'Ports & Routes')}</button>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:40px"></div>
      <div class="skel" style="height:140px"></div>
    </div>
  </div>
{:else if error || !cfg}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if $isAdoptedAp && gatewayOnlyTabReason('lan', tab)}
  <ManagedByGateway head={false} reason={gatewayOnlyTabReason('lan', tab)} />
{:else if tab === 'ip'}
  <LanIpTab
    bind:cfg={() => cfg!, (v) => (cfg = v)}
    bind:fromOctet
    bind:toOctet
    {poolBlock}
    {poolCrossesBlock}
    {poolPrefix}
    {dirty}
    {busy}
    onApply={() => void applyLan()}
  />
{:else if tab === 'ifaces'}
  <LanIfacesTab {ifaces} {busy} onAction={(name, action) => void runIfaceAction(name, action)} />
{:else if tab === 'leases'}
  <LanLeasesTab {leases} {busy} bind:query={leaseQuery} onMakeStatic={(l) => void makeStatic(l)} />
{:else if tab === 'dns'}
  <LanDnsTab
    bind:dns
    bind:dnsUseIsp
    bind:dnsServersTxt
    {domains}
    {cnames}
    bind:busy
    bind:drafts={dnsDrafts}
    onSaveDns={() => void saveDns()}
    onChanged={load}
  />
{:else}
  <LanPortsRoutesTab
    {portSnap}
    {portSnapLoading}
    {portSnapErr}
    {routes}
    {ifaces}
    bind:busy
    bind:draft={routeDraft}
    onRetryPorts={() => void loadPortSnap()}
    onReload={load}
  />
{/if}

{#if !loading && !error && cfg}
  <LuciMap maxWidth={LAN_LUCI[tab].maxWidth} rows={LAN_LUCI[tab].rows} />
{/if}

<LanApplyConfirm
  open={lanConfirmOpen}
  warnings={lanConfirmWarnings}
  diffs={lanConfirmDiffs}
  {busy}
  onConfirm={async () => {
    await executeApplyLan(lanConfirmWarnings);
  }}
  onCancel={() => (lanConfirmOpen = false)}
/>

<Modal
  open={!!stopIfaceTarget}
  title={tr('lan.stopInterface2', 'Stop \'{stopIfaceTarget}\' interface?', { stopIfaceTarget })}
  message={t('iface.stopMgmtNeedsConfirm', { name: stopIfaceTarget })}
  confirmLabel={tr('lan.stopInterface', 'Stop interface')}
  danger={true}
  {busy}
  onConfirm={() => {
    const target = stopIfaceTarget;
    stopIfaceTarget = '';
    void runIfaceAction(target, 'down', true);
  }}
  onCancel={() => {
    stopIfaceTarget = '';
  }}
/>
