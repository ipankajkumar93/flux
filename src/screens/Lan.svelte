<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import TagInput from '../components/TagInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadLan, saveLan, loadDnsAndRecords, saveDnsCfg, addLocalDomain, addLocalCname, deleteDhcpSection,
    loadActiveLeases, loadRoutesAndVlans, addStaticRoute, deleteNetworkSection, addBridgeVlan,
    loadInterfaces, interfaceAction,
    DNS_PRESETS, type LanCfg, type DnsCfg, type LocalDomain, type LocalCname, type ActiveLease, type StaticRoute, type BridgeVlan, type NetInterfaceStatus
  } from '../lib/lan';
  import { formatUptime } from '../lib/net';
  import { assessLanRisk } from '../lib/mgmtGuard';
  import { getExternalConflictWarning } from '../lib/uciTx';
  import { reserveIp } from '../lib/devices';
  import {
    isIpv4, isNetmask, isIntIn, isLeaseTime, isHostnameOrIp,
    formatSubnetRange, formatDhcpPoolRange, dhcpPoolBlock, dhcpPoolPrefix, dhcpPoolToOctets, dhcpOctetsToStartLimit
  } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  type Tab = 'ip' | 'ifaces' | 'leases' | 'dns' | 'adv';
  let tab: Tab = 'ip';

  const LEASE_PRESETS = [
    { label: '1h', value: '1h' },
    { label: '12h', value: '12h' },
    { label: '24h', value: '24h' },
    { label: '7 days', value: '7d' }
  ] as const;

  function leaseMatches(current: string, presetValue: string): boolean {
    const v = current.trim().toLowerCase();
    if (v === presetValue) return true;
    if (presetValue === '1h') return v === '60m' || v === '3600' || v === '3600s';
    if (presetValue === '12h') return v === '720m' || v === '43200' || v === '43200s';
    if (presetValue === '24h') return v === '1d' || v === '86400' || v === '86400s';
    if (presetValue === '7d') return v === '168h' || v === '1w';
    return false;
  }

  let cfg: LanCfg | null = null;
  let orig = '';
  let fromOctet = '100';
  let toOctet = '249';
  let origFromOctet = '100';
  let origToOctet = '249';
  let lastValidPrefix = '192.168.1.';
  // Which 256-address block of the LAN the DHCP pool sits in. 0 on /24 and narrower networks; on
  // /16 or /23 the pool can be elsewhere, and From/To only edit the last octet within that block.
  let poolBlock = 0;
  let dns: DnsCfg | null = null;
  let dnsServersTxt = '';
  let dnsMode: 'isp' | 'custom' = 'isp';
  let dnsOrig = '';
  let domains: LocalDomain[] = [];
  let cnames: LocalCname[] = [];
  let leases: ActiveLease[] = [];
  let routes: StaticRoute[] = [];
  let vlans: BridgeVlan[] = [];
  let bridges: string[] = ['br-lan'];
  let ifaces: NetInterfaceStatus[] = [];
  let leaseQuery = '';
  $: filteredLeases = leaseQuery.trim()
    ? leases.filter((l) => {
        const q = leaseQuery.trim().toLowerCase();
        return (l.hostname || '').toLowerCase().includes(q) || l.ip.toLowerCase().includes(q) || l.mac.toLowerCase().includes(q);
      })
    : leases;

  let lanConfirmOpen = false;
  let lanConfirmWarnings: string[] = [];
  let lanConfirmDiffs: { label: string; before: string; after: string }[] = [];
  let stopIfaceTarget = '';

  let loading = true;
  let error = '';
  let busy = false;

  // drafts
  let domName = '', domIp = '';
  let cnAlias = '', cnTarget = '';
  let rtTarget = '', rtMask = '255.255.255.0', rtGw = '', rtIf = 'lan';
  let vlanDevice = 'br-lan', vlanId = '10', vlanPorts = 'lan1 lan2';

  $: routeIfOptions = Array.from(new Set([
    ...ifaces.map((i) => i.name).filter(Boolean),
    ...(rtIf ? [rtIf] : []),
    'lan'
  ]));

  async function load() {
    loading = true;
    try {
      const [l, dr, ls, rv, ifs] = await Promise.all([
        loadLan(),
        loadDnsAndRecords().catch(() => ({ dns: null, domains: [], cnames: [] })),
        loadActiveLeases().catch(() => []),
        loadRoutesAndVlans().catch(() => ({ routes: [], vlans: [], bridges: ['br-lan'] })),
        loadInterfaces().catch(() => [])
      ]);
      cfg = l; orig = JSON.stringify(l);
      initPoolOctets(l);
      dns = dr.dns;
      dnsServersTxt = dr.dns ? dr.dns.servers.join(' ') : '';
      dnsMode = dr.dns && dr.dns.servers.length ? 'custom' : 'isp';
      dnsOrig = JSON.stringify({ dns, dnsServersTxt, dnsMode });
      domains = dr.domains; cnames = dr.cnames;
      leases = ls; routes = rv.routes; vlans = rv.vlans;
      bridges = rv.bridges?.length ? rv.bridges : ['br-lan'];
      if (!bridges.includes(vlanDevice)) vlanDevice = bridges[0];
      ifaces = ifs;
      if (ifaces.length && !ifaces.some((i) => i.name === rtIf)) rtIf = ifaces[0].name;
      error = '';
    } catch { error = 'Could not read the LAN configuration.'; }
    finally { loading = false; }
  }
  onMount(load);
  function initPoolOctets(l: LanCfg) {
    const pool = dhcpPoolToOctets(l.ipaddr, l.netmask, l.start, l.limit);
    fromOctet = pool?.fromOctet ?? l.start;
    toOctet = pool?.toOctet ?? '249';
    origFromOctet = fromOctet;
    origToOctet = toOctet;
    poolBlock = dhcpPoolBlock(l.start);
    if (pool?.prefix) lastValidPrefix = pool.prefix;
  }

  $: {
    const nextPrefix = dhcpPoolPrefix(cfg?.ipaddr ?? '', cfg?.netmask ?? '', poolBlock);
    if (nextPrefix) lastValidPrefix = nextPrefix;
  }
  $: poolPrefix = lastValidPrefix;
  $: poolCheck = cfg && cfg.dhcp && isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask)
    ? dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolPrefix)
    : null;
  $: fromInvalid = Boolean(cfg && cfg.dhcp && isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask) && (!isIntIn(fromOctet, 0, 255) || (poolCheck && !poolCheck.ok && poolCheck.error.startsWith('From'))));
  $: toInvalid = Boolean(cfg && cfg.dhcp && isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask) && (!isIntIn(toOctet, 0, 255) || (poolCheck && !poolCheck.ok && poolCheck.error.startsWith('To'))));

  function onPoolOctetInput() {
    if (!cfg) return;
    const res = dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolPrefix);
    if (res.ok) cfg = { ...cfg, start: res.start, limit: res.limit };
  }

  $: dirty = cfg
    ? JSON.stringify(cfg) !== orig || (cfg.dhcp && (fromOctet !== origFromOctet || toOctet !== origToOctet))
    : false;

  function problem(c: LanCfg): string {
    if (!isIpv4(c.ipaddr)) return 'Enter a valid router address (e.g. 192.168.1.1)';
    if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
    if (c.dhcp) {
      const pool = dhcpOctetsToStartLimit(c.ipaddr, c.netmask, fromOctet, toOctet, poolPrefix);
      if (!pool.ok) return pool.error;
      if (!isLeaseTime(c.leasetime)) return 'Lease time looks like 12h, 30m or 7d';
    }
    return '';
  }

  async function executeApplyLan(warnings: string[] = []): Promise<boolean> {
    if (!cfg) return false;
    busy = true;
    const prev: LanCfg = orig ? JSON.parse(orig) : cfg;
    const ipChanged = prev.ipaddr.trim() !== cfg.ipaddr.trim();
    try {
      await saveLan(cfg);
      const snap = JSON.stringify(cfg);
      orig = snap;
      origFromOctet = fromOctet;
      origToOctet = toOctet;
      lanConfirmOpen = false;
      startRollbackConfirm('LAN settings', {
        timeout: 120,
        newIp: ipChanged ? cfg.ipaddr.trim() : undefined,
        warnings,
        configs: ['network', 'dhcp'],
        onKeep: () => {
          orig = snap;
          origFromOctet = fromOctet;
          origToOctet = toOctet;
        },
        onRevert: load
      });
      return true;
    } catch (e: any) { toast(e?.message || 'Could not apply changes', 'error'); return false; }
    finally { busy = false; }
  }

  async function applyLan(skipPrompt = false): Promise<boolean> {
    if (!cfg) return false;
    const bad = problem(cfg);
    if (bad) { toast(bad, 'error'); return false; }
    const prev: LanCfg = orig ? JSON.parse(orig) : cfg;
    if (cfg.dhcp && (fromOctet !== origFromOctet || toOctet !== origToOctet || prev.ipaddr !== cfg.ipaddr || prev.netmask !== cfg.netmask)) {
      const synced = dhcpOctetsToStartLimit(cfg.ipaddr, cfg.netmask, fromOctet, toOctet, poolPrefix);
      if (synced.ok) cfg = { ...cfg, start: synced.start, limit: synced.limit };
    }
    const diffs: { label: string; before: string; after: string }[] = [];
    if (prev.ipaddr !== cfg.ipaddr) diffs.push({ label: 'Router IP', before: prev.ipaddr || '—', after: cfg.ipaddr });
    if (prev.netmask !== cfg.netmask) diffs.push({ label: 'Subnet mask', before: prev.netmask || '—', after: cfg.netmask });
    if (prev.dhcp !== cfg.dhcp) diffs.push({ label: 'DHCP server', before: prev.dhcp ? 'Enabled' : 'Disabled', after: cfg.dhcp ? 'Enabled' : 'Disabled' });
    const prevPool = prev.dhcp ? formatDhcpPoolRange(prev.ipaddr, prev.netmask, prev.start, prev.limit) || `${prev.start}+${prev.limit}` : 'Off';
    const nextPool = cfg.dhcp ? formatDhcpPoolRange(cfg.ipaddr, cfg.netmask, cfg.start, cfg.limit) || `${cfg.start}+${cfg.limit}` : 'Off';
    if (prevPool !== nextPool) diffs.push({ label: 'DHCP pool', before: prevPool, after: nextPool });
    if (cfg.dhcp && prev.leasetime !== cfg.leasetime) diffs.push({ label: 'Lease time', before: prev.leasetime || '12h', after: cfg.leasetime });
    const prevDns = (prev.dhcpDnsOption || '').trim() || 'Router IP';
    const nextDns = (cfg.dhcpDnsOption || '').trim() || 'Router IP';
    if (prevDns !== nextDns) diffs.push({ label: 'Custom DNS', before: prevDns, after: nextDns });

    const risk = assessLanRisk({
      prevIp: prev.ipaddr,
      prevMask: prev.netmask,
      nextIp: cfg.ipaddr,
      nextMask: cfg.netmask,
      prevDhcp: prev.dhcp,
      nextDhcp: cfg.dhcp
    });
    const extWarn = await getExternalConflictWarning(['network', 'dhcp']);
    const warnings = [...risk.warnings, ...(extWarn ? [extWarn] : [])];
    if (!skipPrompt && (warnings.length || diffs.length)) {
      lanConfirmWarnings = warnings;
      lanConfirmDiffs = diffs;
      lanConfirmOpen = true;
      return false;
    }
    return executeApplyLan(warnings);
  }

  async function runIfaceAction(name: string, action: 'up' | 'down' | 'restart') {
    if (action === 'down' && name === 'lan' && !stopIfaceTarget) {
      stopIfaceTarget = name;
      return;
    }
    busy = true;
    try {
      await interfaceAction(name, action);
      stopIfaceTarget = '';
      ifaces = await loadInterfaces().catch(() => ifaces);
      toast(`Interface "${name}" updated`);
    } catch {
      toast(`Could not ${action} interface "${name}"`, 'error');
    } finally {
      busy = false;
    }
  }

  async function makeStatic(l: ActiveLease) {
    busy = true;
    try { await reserveIp(l.mac, l.ip, l.hostname || l.mac, null); toast(`Fixed IP ${l.ip} saved`); await load(); }
    catch { toast('Could not save fixed IP', 'error'); }
    finally { busy = false; }
  }

  $: normalizedDns = dnsServersTxt.trim().split(/[\s,;]+/).filter(Boolean).join(' ');
  $: activeDnsPreset = dnsMode === 'isp'
    ? 'isp'
    : (DNS_PRESETS.find((p) => p.id !== 'isp' && p.servers.join(' ') === normalizedDns)?.id ?? 'custom');

  function selectDnsPreset(p: { id: string; servers: string[] }) {
    if (p.id === 'isp') {
      dnsMode = 'isp';
      dnsServersTxt = '';
    } else {
      dnsMode = 'custom';
      dnsServersTxt = p.servers.join(' ');
    }
  }

  async function saveDns(): Promise<boolean> {
    if (!dns) return false;
    const servers = dnsMode === 'isp' ? [] : dnsServersTxt.trim().split(/[\s,;]+/).filter(Boolean);
    if (servers.some((s) => !isIpv4(s))) { toast('Upstream DNS servers must be IPv4 addresses', 'error'); return false; }
    busy = true;
    try {
      await saveDnsCfg({ ...dns, servers });
      toast('DNS settings saved');
      await load();
      return true;
    }
    catch { toast('Could not save DNS settings', 'error'); return false; }
    finally { busy = false; }
  }

  function isLanDirty() {
    return !$session.readOnly && Boolean(cfg && orig && (JSON.stringify(cfg) !== orig || (cfg.dhcp && (fromOctet !== origFromOctet || toOctet !== origToOctet))));
  }
  function isDnsDirty() {
    return !$session.readOnly && Boolean(dns && dnsOrig && JSON.stringify({ dns, dnsServersTxt, dnsMode }) !== dnsOrig);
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
        cfg = JSON.parse(orig);
        if (cfg) initPoolOctets(cfg);
      }
      if (dnsOrig) {
        const snap = JSON.parse(dnsOrig);
        dns = snap.dns;
        dnsServersTxt = snap.dnsServersTxt;
        dnsMode = snap.dnsMode;
      }
    }
  };
  onDestroy(registerUnsavedGuard(lanGuard));
  function selectTab(next: Tab) {
    if (tab === next) return;
    guardNavigation(() => { tab = next; }, [lanGuard]);
  }

  async function addDomain() {
    if (!isHostnameOrIp(domName) || !isIpv4(domIp)) { toast('Enter a valid hostname and IPv4 address', 'error'); return; }
    busy = true;
    try { await addLocalDomain(domName, domIp); domName = ''; domIp = ''; toast('Local hostname added'); await load(); }
    catch { toast('Could not add hostname', 'error'); }
    finally { busy = false; }
  }
  async function addCname() {
    if (!isHostnameOrIp(cnAlias) || !isHostnameOrIp(cnTarget)) { toast('Enter valid alias and target hostnames', 'error'); return; }
    busy = true;
    try { await addLocalCname(cnAlias, cnTarget); cnAlias = ''; cnTarget = ''; toast('CNAME alias added'); await load(); }
    catch { toast('Could not add CNAME', 'error'); }
    finally { busy = false; }
  }
  async function delDhcp(id: string) {
    busy = true;
    try { await deleteDhcpSection(id); toast('Entry removed', 'info'); await load(); }
    catch { toast('Could not remove entry', 'error'); }
    finally { busy = false; }
  }

  async function addRoute() {
    if (!isIpv4(rtTarget) || !isNetmask(rtMask) || !isIpv4(rtGw)) { toast('Enter valid target, netmask, and gateway IPs', 'error'); return; }
    busy = true;
    try {
      await addStaticRoute({ iface: rtIf, target: rtTarget, netmask: rtMask, gateway: rtGw });
      rtTarget = ''; rtGw = '';
      startRollbackConfirm('Static route', { onKeep: load, onRevert: load });
    } catch { toast('Could not add route', 'error'); }
    finally { busy = false; }
  }
  async function addVlan() {
    if (!isIntIn(vlanId, 1, 4094)) { toast('VLAN ID must be 1–4094', 'error'); return; }
    const ports = vlanPorts.trim().split(/[\s,;]+/).filter(Boolean);
    if (!ports.length) { toast('Enter at least one port (e.g. lan1 lan2)', 'error'); return; }
    busy = true;
    try {
      await addBridgeVlan(vlanDevice, vlanId, ports);
      startRollbackConfirm(`Bridge VLAN ${vlanId}`, { onKeep: load, onRevert: load });
    } catch { toast('Could not add bridge VLAN', 'error'); }
    finally { busy = false; }
  }
  async function delNet(id: string) {
    busy = true;
    try { await deleteNetworkSection(id); startRollbackConfirm('Network update', { onKeep: load, onRevert: load }); }
    catch { toast('Could not remove item', 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">Local Network</div><h1>LAN</h1><p>Your home network IP range, active DHCP leases, local DNS names, VLANs, and routes.</p></div></div>

<div class="seg" role="tablist">
  <button class:active={tab === 'ip'} on:click={() => selectTab('ip')}>IP &amp; DHCP</button>
  <button class:active={tab === 'ifaces'} on:click={() => selectTab('ifaces')}>Interfaces ({ifaces.length})</button>
  <button class:active={tab === 'leases'} on:click={() => selectTab('leases')}>Active Leases ({leases.length})</button>
  <button class:active={tab === 'dns'} on:click={() => selectTab('dns')}>DNS &amp; Local Names</button>
  <button class:active={tab === 'adv'} on:click={() => selectTab('adv')}>Ports, VLANs &amp; Routes</button>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:140px"></div></div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if tab === 'ip'}
  <div class="panel" style="max-width:820px"><div class="panel-b">
    <div class="form-row"><div class="lbl">Router address<Help text="The router's own address on your network. Changing it disconnects you briefly." /></div><div class="ctl"><input type="text" bind:value={cfg.ipaddr} disabled={$session.readOnly} /></div></div>
    <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" bind:value={cfg.netmask} disabled={$session.readOnly} /></div></div>
    {#if isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask)}
      {@const poolText = poolCheck ? (poolCheck.ok ? `${poolCheck.fromIp} – ${poolCheck.toIp}` : '') : formatDhcpPoolRange(cfg.ipaddr, cfg.netmask, cfg.start, cfg.limit)}
      <div class="form-row">
        <div class="lbl">Subnet &amp; DHCP range<Help text="Live IPv4 range and DHCP address pool calculated from your router address and mask." /></div>
        <div class="ctl">
          <div class="ro-box">
            <div class="ro-row">
              <span class="ro-tag">Subnet</span>
              <span class="ro-val mono">{formatSubnetRange(cfg.ipaddr, cfg.netmask)}</span>
            </div>
            <div class="ro-row">
              <span class="ro-tag">DHCP pool</span>
              {#if !cfg.dhcp}
                <span class="ro-sub">Disabled (DHCPv4 &amp; IPv6 RA/DHCPv6)</span>
              {:else if poolCheck && !poolCheck.ok}
                <span class="ro-val ro-err">Invalid range</span>
              {:else}
                <span class="ro-val mono">{poolText || '—'}</span>
              {/if}
            </div>
          </div>
        </div>
      </div>
    {/if}
    <div class="form-row"><div class="lbl">Hand out addresses (DHCP)<Help text="Automatically gives devices IPv4 (DHCP) and IPv6 (RA/DHCPv6) addresses. Turn off on a secondary Access Point." /></div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.dhcp} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
    {#if cfg.dhcp}
      <div class="form-row">
        <div class="lbl"><label for="lan-dhcp-from">From</label><Help text="First IPv4 address handed out by DHCP (e.g. 192.168.1.100). The network prefix matches your Router address." /></div>
        <div class="ctl">
          <div class="ip-split" class:field-err={fromInvalid} class:disabled={$session.readOnly}>
            <span class="ip-prefix mono" aria-hidden="true">{poolPrefix}</span>
            <input id="lan-dhcp-from" type="text" class="mono" inputmode="numeric" maxlength="3" aria-label={`DHCP pool From last octet (${poolPrefix})`} bind:value={fromOctet} on:input={onPoolOctetInput} disabled={$session.readOnly} />
          </div>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl"><label for="lan-dhcp-to">To</label><Help text="Last IPv4 address handed out by DHCP (e.g. 192.168.1.249). Must be within the same subnet and at or above From." /></div>
        <div class="ctl">
          <div class="ip-split" class:field-err={toInvalid} class:disabled={$session.readOnly}>
            <span class="ip-prefix mono" aria-hidden="true">{poolPrefix}</span>
            <input id="lan-dhcp-to" type="text" class="mono" inputmode="numeric" maxlength="3" aria-label={`DHCP pool To last octet (${poolPrefix})`} bind:value={toOctet} on:input={onPoolOctetInput} disabled={$session.readOnly} />
          </div>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Lease time<Help text="How long a device keeps its DHCP IP address before renewing (saved to OpenWrt as 1h, 12h, 24h, or 7d)." /></div>
        <div class="ctl">
          <div class="seg seg-inline" role="group" aria-label="Lease time">
            {#each LEASE_PRESETS as p}
              <button
                type="button"
                class:active={leaseMatches(cfg.leasetime, p.value)}
                aria-pressed={leaseMatches(cfg.leasetime, p.value)}
                disabled={$session.readOnly}
                on:click={() => { if (cfg) cfg = { ...cfg, leasetime: p.value }; }}
              >{p.label}</button>
            {/each}
          </div>
          {#if !LEASE_PRESETS.some((p) => leaseMatches(cfg?.leasetime ?? '', p.value))}
            <span class="hint">Current custom value: <span class="mono">{cfg.leasetime}</span></span>
          {/if}
        </div>
      </div>
      <div class="form-row"><div class="lbl">Custom DHCP DNS (Option 6)<Help text="Optional: advertise other DNS servers (like Pi-hole) to LAN clients instead of this router." /></div><div class="ctl"><TagInput bind:value={cfg.dhcpDnsOption} sep="," placeholder="192.168.1.50" validate={isIpv4} disabled={$session.readOnly} /></div></div>
    {/if}
    {#if !$session.readOnly}
      <div class="form-actions"><button class="btn primary" on:click={() => applyLan()} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
    {/if}
  </div></div>
{:else if tab === 'ifaces'}
  <div class="panel">
    <div class="panel-h"><h2>Network Interfaces</h2><span class="statechip {ifaces.some((i) => i.up) ? 'st-ok' : 'st-sched'}">{ifaces.filter((i) => i.up).length} / {ifaces.length} up</span></div>
    <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
      <thead><tr><th>Interface</th><th>Protocol / Device</th><th>Addresses</th><th>Uptime</th><th style="text-align:right">Actions</th></tr></thead>
      <tbody>
        {#each ifaces as iface}
          <tr style="cursor:default">
            <td>
              <b>{iface.name}</b>
              <div><span class="statechip {iface.up ? 'st-ok' : iface.pending ? 'st-paused' : 'st-sched'}">{iface.up ? 'Up' : iface.pending ? 'Connecting' : 'Down'}</span></div>
            </td>
            <td class="mono">{iface.proto}{iface.device ? ` · ${iface.device}` : ''}</td>
            <td class="mono">
              {#if iface.ipv4.length || iface.ipv6.length}
                {#each iface.ipv4 as a}<div>{a}</div>{/each}
                {#each iface.ipv6 as a}<div class="hint">{a}</div>{/each}
              {:else}
                <span class="hint">—</span>
              {/if}
            </td>
            <td class="mono hint">{iface.up ? formatUptime(iface.uptimeSec) : '—'}</td>
            <td style="text-align:right;white-space:nowrap">
              {#if !$session.readOnly}
                {#if iface.up}
                  <button class="btn sm" on:click={() => runIfaceAction(iface.name, 'restart')} disabled={busy}>Restart</button>
                  <button class="btn sm ghost" on:click={() => runIfaceAction(iface.name, 'down')} disabled={busy}>Stop</button>
                {:else}
                  <button class="btn sm primary" on:click={() => runIfaceAction(iface.name, 'up')} disabled={busy}>Start</button>
                {/if}
              {/if}
            </td>
          </tr>
        {/each}
        {#if !ifaces.length}
          <tr><td colspan="5" style="color:var(--muted);padding:22px">No logical network interfaces reported by netifd.</td></tr>
        {/if}
      </tbody>
    </table></div>
    <div class="mcard-list">
      {#each ifaces as iface}
        <div class="mcard">
          <div class="mcard-h">
            <div>
              <b>{iface.name}</b>
              <div class="hint mono">{iface.proto}{iface.device ? ` · ${iface.device}` : ''}</div>
            </div>
            <span class="statechip {iface.up ? 'st-ok' : iface.pending ? 'st-paused' : 'st-sched'}">{iface.up ? 'Up' : iface.pending ? 'Connecting' : 'Down'}</span>
          </div>
          <div class="mcard-meta mono">
            {#if iface.ipv4.length || iface.ipv6.length}
              {#each iface.ipv4 as a}<span>{a}</span>{/each}
              {#each iface.ipv6 as a}<span class="hint">{a}</span>{/each}
            {:else}
              <span>No IP assigned</span>
            {/if}
            {#if iface.up}<span>Up {formatUptime(iface.uptimeSec)}</span>{/if}
          </div>
          {#if !$session.readOnly}
            <div class="mcard-actions">
              {#if iface.up}
                <button class="btn sm" on:click={() => runIfaceAction(iface.name, 'restart')} disabled={busy}>Restart</button>
                <button class="btn sm ghost" on:click={() => runIfaceAction(iface.name, 'down')} disabled={busy}>Stop</button>
              {:else}
                <button class="btn sm primary" on:click={() => runIfaceAction(iface.name, 'up')} disabled={busy}>Start</button>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
      {#if !ifaces.length}
        <div class="mcard-empty">No logical network interfaces reported by netifd.</div>
      {/if}
    </div>
  </div>
{:else if tab === 'leases'}
  <div class="panel">
    <div class="panel-h">
      <h2>Active DHCP Leases</h2>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span class="statechip st-ok">{leases.length} active</span>
        {#if leases.length > 0}
          <input class="tsearch" type="search" placeholder="Search host, IP or MAC…" bind:value={leaseQuery} aria-label="Search DHCP leases" />
        {/if}
      </div>
    </div>
    <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
      <thead><tr><th>Hostname</th><th>IP Address</th><th>MAC</th><th>Expires</th><th style="text-align:right">Action</th></tr></thead>
      <tbody>
        {#each filteredLeases as l}
          <tr style="cursor:default">
            <td><b>{l.hostname || '(unnamed)'}</b></td>
            <td class="mono">{l.ip}</td>
            <td class="mono hint">{l.mac}</td>
            <td class="mono hint">{l.expiresSec > 0 ? Math.round(l.expiresSec / 60) + 'm' : '—'}</td>
            <td style="text-align:right">
              {#if !$session.readOnly}
                <button class="btn sm" on:click={() => makeStatic(l)} disabled={busy}>Make static</button>
              {/if}
            </td>
          </tr>
        {/each}
        {#if !filteredLeases.length}<tr><td colspan="5" style="color:var(--muted);padding:22px">{leaseQuery.trim() ? 'No matching DHCP leases.' : 'No active DHCP leases.'}</td></tr>{/if}
      </tbody>
    </table></div>
    <div class="mcard-list">
      {#each filteredLeases as l}
        <div class="mcard">
          <div class="mcard-h">
            <b>{l.hostname || '(unnamed)'}</b>
            <span class="chip mono">{l.ip}</span>
          </div>
          <div class="mcard-meta mono">
            <span>{l.mac}</span>
            <span>Expires: {l.expiresSec > 0 ? Math.round(l.expiresSec / 60) + 'm' : '—'}</span>
          </div>
          {#if !$session.readOnly}
            <div class="mcard-actions">
              <button class="btn sm" on:click={() => makeStatic(l)} disabled={busy}>Make static</button>
            </div>
          {/if}
        </div>
      {/each}
      {#if !filteredLeases.length}<div class="mcard-empty">{leaseQuery.trim() ? 'No matching DHCP leases.' : 'No active DHCP leases.'}</div>{/if}
    </div>
  </div>
{:else if tab === 'dns'}
  {#if dns}
    <div class="panel" style="max-width:760px;margin-bottom:16px">
      <div class="panel-h"><h2>DNS Resolver (dnsmasq)</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">Local domain suffix<Help text="Allows reaching local devices by name, e.g. nas.lan." /></div><div class="ctl"><input type="text" bind:value={dns.domain} disabled={$session.readOnly} /></div></div>
        <div class="form-row"><div class="lbl">Upstream DNS preset<Help text="Choose who resolves internet domain names for your home." /></div>
          <div class="ctl" style="flex-wrap:wrap;gap:6px">
            {#each DNS_PRESETS as p}
              <button
                class="btn sm {activeDnsPreset === p.id ? 'primary' : ''}"
                type="button"
                aria-pressed={activeDnsPreset === p.id}
                on:click={() => selectDnsPreset(p)}
                disabled={$session.readOnly}
              >{p.label}</button>
            {/each}
            <button
              class="btn sm {activeDnsPreset === 'custom' ? 'primary' : ''}"
              type="button"
              aria-pressed={activeDnsPreset === 'custom'}
              on:click={() => (dnsMode = 'custom')}
              disabled={$session.readOnly}
            >Custom</button>
          </div>
        </div>
        <div class="form-row"><div class="lbl">Custom DNS forwarders<Help text="Disabled when using ISP / Upstream DNS. Pick Custom or a provider above to enter custom servers." /></div>
          <div class="ctl">
            <TagInput
              bind:value={dnsServersTxt}
              sep=" "
              placeholder={dnsMode === 'isp' ? 'Using ISP / Upstream DNS automatically' : '1.1.1.1'}
              hint={dnsMode === 'isp' ? 'Select Custom or a DNS provider above to enter forwarders' : 'Press Enter, comma, or space to add multiple values'}
              validate={isIpv4}
              disabled={dnsMode === 'isp' || $session.readOnly}
            />
          </div>
        </div>
        <div class="form-row"><div class="lbl">DNS rebind protection<Help text="Blocks upstream DNS replies pointing to private LAN IPs (protects against DNS rebinding attacks)." /></div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={dns.rebindProtection} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <details class="adv" style="margin-top:8px">
          <summary>Advanced DNS &amp; DHCP daemon options</summary>
          <div class="advb">
            <div class="form-row"><div class="lbl">Filter private reverse lookups<Help text="Prevents forwarding reverse DNS lookups for private LAN IPs to upstream ISP servers (boguspriv)." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={dns.boguspriv} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
            <div class="form-row"><div class="lbl">Authoritative DHCP server<Help text="Speeds up client IP re-acquisition after router reboot when this is the only DHCP server on your LAN." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={dns.authoritative} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
            <div class="form-row" style="border:0"><div class="lbl">Log DNS queries<Help text="Writes resolved DNS queries to System Log for troubleshooting (may increase log volume)." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={dns.logqueries} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
          </div>
        </details>
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={saveDns} disabled={busy}>Save DNS</button></div>{/if}
      </div>
    </div>
  {/if}

  <div class="panel" style="max-width:760px;margin-bottom:16px">
    <div class="panel-h"><h2>Local Hostnames</h2><span class="statechip {domains.length ? 'st-ok' : 'st-sched'}">{domains.length} configured</span></div>
    <div class="panel-b">
      {#each domains as d}
        <div class="devrow2">
          <div><b class="mono">{d.name}</b><small class="mono">{d.ip}</small></div>
          {#if !$session.readOnly}<button class="btn sm ghost" on:click={() => delDhcp(d.id)} aria-label={`Remove ${d.name}`}>Remove</button>{/if}
        </div>
      {/each}
      {#if !domains.length}<p class="hint" style="margin:0 0 8px">No custom local hostnames added yet.</p>{/if}
      {#if !$session.readOnly}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <input type="text" bind:value={domName} placeholder="nas.lan" style="flex:1;min-width:150px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addDomain(); } }} />
          <input type="text" class="mono" bind:value={domIp} placeholder="192.168.1.50" style="flex:1;min-width:140px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addDomain(); } }} />
          <button class="btn primary" on:click={addDomain} disabled={busy}>Add hostname</button>
        </div>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:760px">
    <div class="panel-h"><h2>CNAME Aliases</h2><span class="statechip {cnames.length ? 'st-ok' : 'st-sched'}">{cnames.length} configured</span></div>
    <div class="panel-b">
      {#each cnames as c}
        <div class="devrow2">
          <div><b class="mono">{c.cname}</b><small class="mono">→ {c.target}</small></div>
          {#if !$session.readOnly}<button class="btn sm ghost" on:click={() => delDhcp(c.id)} aria-label={`Remove ${c.cname}`}>Remove</button>{/if}
        </div>
      {/each}
      {#if !cnames.length}<p class="hint" style="margin:0 0 8px">No CNAME aliases configured yet.</p>{/if}
      {#if !$session.readOnly}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <input type="text" bind:value={cnAlias} placeholder="plex.lan" style="flex:1;min-width:150px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addCname(); } }} />
          <input type="text" bind:value={cnTarget} placeholder="nas.lan" style="flex:1;min-width:150px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addCname(); } }} />
          <button class="btn primary" on:click={addCname} disabled={busy}>Add alias</button>
        </div>
      {/if}
    </div>
  </div>
{:else}
  <div class="panel" style="max-width:820px;margin-bottom:16px">
    <div class="panel-h"><h2>Bridge VLANs (DSA)</h2><span class="statechip {vlans.length ? 'st-ok' : 'st-sched'}">{vlans.length} active</span></div>
    <div class="panel-b">
      {#each vlans as v}
        <div class="devrow2">
          <div><b class="mono">{v.device}.{v.vlan}</b><small class="mono">Ports: {v.ports.join(', ') || 'none'}</small></div>
          {#if !$session.readOnly}<button class="btn sm ghost" on:click={() => delNet(v.id)} aria-label={`Remove ${v.device}.${v.vlan}`}>Remove</button>{/if}
        </div>
      {/each}
      {#if !vlans.length}<p class="hint" style="margin:0 0 10px">No bridge VLAN filtering sections configured yet.</p>{/if}
      {#if !$session.readOnly}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:flex-start">
          <select bind:value={vlanDevice} style="flex:0 1 120px;min-width:100px" aria-label="Bridge device">
            {#each bridges as b}<option value={b}>{b}</option>{/each}
          </select>
          <input type="text" class="mono" bind:value={vlanId} placeholder="VLAN ID (10)" style="flex:0 1 120px;min-width:90px" />
          <div style="flex:1 1 200px;min-width:0"><TagInput bind:value={vlanPorts} sep=" " placeholder="lan1, lan2:t" hint="Add ports (e.g. lan1, lan2:t for tagged)" /></div>
          <button class="btn primary" on:click={addVlan} disabled={busy || !vlanId.trim()}>Add VLAN</button>
        </div>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:820px">
    <div class="panel-h"><h2>Static Routes</h2><span class="statechip {routes.length ? 'st-ok' : 'st-sched'}">{routes.length} configured</span></div>
    <div class="panel-b">
      {#each routes as r}
        <div class="devrow2">
          <div><b class="mono">{r.target} / {r.netmask}</b><small class="mono">via {r.gateway} ({r.iface})</small></div>
          {#if !$session.readOnly}<button class="btn sm ghost" on:click={() => delNet(r.id)} aria-label={`Remove route ${r.target}`}>Remove</button>{/if}
        </div>
      {/each}
      {#if !routes.length}<p class="hint" style="margin:0 0 10px">No static routes configured.</p>{/if}
      {#if !$session.readOnly}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <select bind:value={rtIf} style="flex:0 1 120px;min-width:100px" aria-label="Route interface">
            {#each routeIfOptions as n}<option value={n}>{n}</option>{/each}
          </select>
          <input type="text" class="mono" bind:value={rtTarget} placeholder="Target IP (10.20.0.0)" style="flex:1 1 140px;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addRoute(); } }} />
          <input type="text" class="mono" bind:value={rtMask} placeholder="255.255.255.0" style="flex:1 1 130px;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addRoute(); } }} />
          <input type="text" class="mono" bind:value={rtGw} placeholder="Gateway (192.168.1.2)" style="flex:1 1 140px;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addRoute(); } }} />
          <button class="btn primary" on:click={addRoute} disabled={busy}>Add route</button>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if !loading && !error && cfg}
<LuciMap maxWidth={tab === 'ip' ? '820px' : tab === 'ifaces' ? 'none' : tab === 'leases' ? '820px' : tab === 'dns' ? '760px' : '820px'} rows={tab === 'ip'
  ? [
      { what: 'Router LAN IP address & subnet mask', luci: 'Network → Interfaces → lan → Edit → General Settings', config: '/etc/config/network' },
      { what: 'DHCP Server toggle, IP pool From/To (start/limit), lease time & custom DHCP DNS (Option 6)', luci: 'Network → Interfaces → lan → Edit → DHCP Server', config: '/etc/config/dhcp' }
    ]
  : tab === 'ifaces'
  ? [
      { what: 'Live interface status & Connect / Stop / Restart controls', luci: 'Network → Interfaces', config: 'netifd (network.interface.*)' }
    ]
  : tab === 'leases'
  ? [
      { what: 'Active DHCP leases list', luci: 'Status → Overview (Active DHCP Leases)', config: '/tmp/dhcp.leases' },
      { what: 'Reserve / pin a device IP statically', luci: 'Network → DHCP and DNS → Static Leases', config: '/etc/config/dhcp' }
    ]
  : tab === 'dns'
  ? [
      { what: 'Upstream DNS forwarders, rebind protection, boguspriv, authoritative DHCP & query logging', luci: 'Network → DHCP and DNS → General / Filter / Resolv & Hosts Files', config: '/etc/config/dhcp (dnsmasq)' },
      { what: 'Local Hostnames & CNAME aliases', luci: 'Network → DHCP and DNS → Hostnames / CNAME', config: '/etc/config/dhcp' }
    ]
  : [
      { what: 'Bridge VLANs (DSA port memberships & tagged/untagged VLAN IDs)', luci: 'Network → Interfaces → Devices → br-lan → Configure → Bridge VLAN filtering', config: '/etc/config/network' },
      { what: 'Static IPv4 routes', luci: 'Network → Routing → Static IPv4 Routes', config: '/etc/config/network' }
    ]} />
{/if}

<Modal
  open={lanConfirmOpen}
  title={lanConfirmWarnings.length ? 'Confirm LAN connection change' : 'Review LAN changes'}
  confirmLabel="Apply with rollback timer"
  danger={lanConfirmWarnings.length > 0}
  {busy}
  onConfirm={async () => { await executeApplyLan(lanConfirmWarnings); }}
  onCancel={() => { lanConfirmOpen = false; }}
>
  {#if lanConfirmDiffs.length}
    <div class="ro-box" style="width:100%;margin-bottom:10px">
      {#each lanConfirmDiffs as d}
        <div class="ro-row">
          <span class="ro-tag">{d.label}</span>
          <span class="ro-val mono">{d.before} → {d.after}</span>
        </div>
      {/each}
    </div>
  {/if}
  {#if lanConfirmWarnings.length}
    <ul style="margin:0 0 8px;padding-left:18px;display:grid;gap:6px;font-size:13px;line-height:1.45">
      {#each lanConfirmWarnings as w}<li>{w}</li>{/each}
    </ul>
  {/if}
  <p class="hint" style="margin:0">Auto-rollback will restore your previous settings if you cannot confirm within 120 seconds.</p>
</Modal>

<Modal
  open={!!stopIfaceTarget}
  title="Stop '{stopIfaceTarget}' interface?"
  message="Stopping the LAN management interface can immediately disconnect you from this router until restored."
  confirmLabel="Stop interface"
  danger={true}
  {busy}
  onConfirm={() => { const t = stopIfaceTarget; stopIfaceTarget = ''; void runIfaceAction(t, 'down'); }}
  onCancel={() => { stopIfaceTarget = ''; }}
/>

<style>
  .ip-split {
    display: inline-flex;
    align-items: stretch;
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: hidden;
    background: var(--panel);
    transition: border-color .15s, box-shadow .15s, background-color .15s;
  }
  :global(:root[data-theme="dark"]) .ip-split:not(.disabled) {
    background: #0e1013;
    border-color: var(--line-strong);
  }
  .ip-split:focus-within:not(.disabled) {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .ip-split.field-err {
    border-color: var(--crit);
    box-shadow: 0 0 0 3px rgba(248, 113, 113, .16);
  }
  .ip-split.disabled {
    background: var(--panel-2);
    opacity: .75;
  }
  .ip-prefix {
    display: inline-flex;
    align-items: center;
    padding: 10px 8px 10px 12px;
    background: var(--panel-2);
    color: var(--muted);
    border-right: 1px solid var(--line);
    font-size: 14px;
    user-select: none;
  }
  .ip-split input {
    width: 72px;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: transparent !important;
    padding: 10px 12px;
  }
  .seg-inline {
    margin: 0;
    justify-content: flex-start;
  }
  .seg-inline button {
    padding: 7px 14px;
  }
  .seg-inline button:disabled {
    opacity: .6;
    cursor: not-allowed;
  }
</style>
