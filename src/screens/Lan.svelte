<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { pickTab } from '../lib/subTabs';
  import { onMount, onDestroy } from 'svelte';
  import PrivateNumbers from '../components/PrivateNumbers.svelte';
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
  import type { SegmentsSnapshot } from '../lib/segments';
  import {
    saveLan,
    lanOverlap,
    saveDnsCfg,
    noresolvFor,
    splitDnsServers,
    type LanCfg,
    type DnsCfg,
    type LocalDomain,
    type LocalCname,
    type ActiveLease,
    type StaticRoute,
    type NetInterfaceStatus
  } from '../lib/lan';
  import { t } from '../lib/i18n';
  import { isIpv4, isNetmask, isDnsmasqServer, isRebindDomain, dhcpPoolBlock, dhcpOctetsToStartLimit } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard, type UnsavedGuard } from '../lib/unsaved';
  import {
    LAN_LUCI,
    lanFormProblem,
    poolFromCfg,
    type DnsDrafts,
    type LanDiff,
    type LanTab,
    type RouteDraft
  } from '../lib/lanView';
  import { fetchLanPage, lanPreflight } from '../lib/lanRun';

  const tab = $derived(pickTab<LanTab>($subPath[0], ['ip-dhcp', 'interfaces', 'active-leases', 'dns-local-names', 'ports-routes']));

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
  /** Read-only port map of Ports & Routes, kept while switching tabs. */
  let portSnap = $state<SegmentsSnapshot | null>(null);

  let lanConfirmOpen = $state(false);
  let lanConfirmWarnings = $state<string[]>([]);
  let lanConfirmDiffs = $state<LanDiff[]>([]);

  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  let dnsDrafts = $state<DnsDrafts>({ domName: '', domIp: '', cnAlias: '', cnTarget: '' });
  let routeDraft = $state<RouteDraft>({ target: '', mask: DEFAULT_NETMASK, gateway: '', iface: 'lan' });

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
    if (prev.ipaddr !== cfg.ipaddr || prev.netmask !== cfg.netmask) {
      busy = true; // waits for the address of a Wi-Fi uplink that is just coming back
      const taken = await lanOverlap($state.snapshot(cfg)).catch(() => ''); // a failed read stops the save itself
      busy = false;
      if (taken) {
        toast(taken, 'error');
        return false;
      }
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
    const badDomain = dns.rebindDomains.find((d) => !isRebindDomain(d));
    if (badDomain) {
      toast(tr('lan.isNotAValidDomain', '"{badDomain}" is not a valid domain name.', { badDomain }), 'error');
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
    tabs: true,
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
  const selectTab = (next: LanTab) => goSub(next === 'ip-dhcp' ? [] : [next]);
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('lan.yourHomeNetworkIpRange', 'Your home network IP range, active DHCP leases, local DNS names, VLANs, and routes.')}</p>
  </div>
</div>

<div class="seg" use:tabStrip role="tablist">
  <button class:active={tab === 'ip-dhcp'} onclick={() => selectTab('ip-dhcp')}>{tr('lan.ipDhcp', 'IP & DHCP')}</button>
  <button class:active={tab === 'interfaces'} onclick={() => selectTab('interfaces')}>{tr('lan.interfaces', 'Interfaces ({count})', { count: ifaces.length })}</button>
  <button class:active={tab === 'active-leases'} onclick={() => selectTab('active-leases')}><PrivateNumbers text={tr('lan.activeLeases', 'Active Leases ({count})', { count: leases.length })} /></button>
  <button class:active={tab === 'dns-local-names'} onclick={() => selectTab('dns-local-names')}>{tr('lan.dnsLocalNames', 'DNS & Local Names')}</button>
  <button class:active={tab === 'ports-routes'} onclick={() => selectTab('ports-routes')}>{tr('lan.portsRoutes', 'Ports & Routes')}</button>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-40"></div>
      <div class="skel u-h-140"></div>
    </div>
  </div>
{:else if error || !cfg}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if $isAdoptedAp && gatewayOnlyTabReason('local-network', tab)}
  <ManagedByGateway head={false} reason={gatewayOnlyTabReason('local-network', tab)} />
{:else if tab === 'ip-dhcp'}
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
{:else if tab === 'interfaces'}
  <LanIfacesTab bind:ifaces bind:busy />
{:else if tab === 'active-leases'}
  <LanLeasesTab {leases} bind:busy bind:query={leaseQuery} onReload={load} />
{:else if tab === 'dns-local-names'}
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
    bind:portSnap
    {routes}
    {ifaces}
    bind:busy
    bind:draft={routeDraft}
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
