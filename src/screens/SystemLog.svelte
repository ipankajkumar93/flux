<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy, tick } from 'svelte';
  import { call } from '../lib/ubus';
  import { getLog, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type LogEntry } from '../lib/net';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  /** Poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
  const LOG_FOLLOW_MS = 3000;

  type Tab = 'syslog' | 'dmesg' | 'net';
  let tab: Tab = 'syslog';

  let entries: LogEntry[] = [];
  let dmesgLines: string[] = [];
  let arpRows: { ip: string; mac: string; dev: string; flags: string }[] = [];
  let routes: { iface: string; target: string; gateway: string }[] = [];

  let loading = true;
  let error = '';
  let query = '';
  let maxLevel = 7;
  let follow = true;
  let copied = false;
  let lastLogAt = 0;
  let listEl: HTMLDivElement;
  let timer: ReturnType<typeof setInterval> | undefined;

  let logInFlight = false; // the follow timer must not stack requests on a slow router (C-79)
  async function loadSyslog() {
    if (logInFlight) return;
    logInFlight = true;
    try {
      entries = await getLog(300);
      lastLogAt = Date.now();
      error = '';
      if (follow) { await tick(); listEl?.scrollTo({ top: listEl.scrollHeight }); }
    } catch { error = 'Could not read the system log from the router.'; }
    finally { loading = false; logInFlight = false; }
  }

  async function loadDmesg() {
    loading = true;
    try {
      // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/bin/dmesg","params":[]}]}'
      const r = await call<any>('file', 'exec', { command: '/bin/dmesg', params: [] }, { retries: 0 }).catch(() =>
        call<any>('file', 'exec', { command: 'dmesg', params: [] }, { retries: 0 })
      );
      dmesgLines = String(r?.stdout || '').split('\n').filter(Boolean).slice(-300);
      error = '';
    } catch { error = 'Could not read kernel log (dmesg).'; }
    finally { loading = false; }
  }

  async function loadNeighbors() {
    loading = true;
    try {
      const [arpRes, dump] = await Promise.all([
        call<any>('file', 'read', { path: '/proc/net/arp' }).catch(() => ({ data: '' })),
        call<any>('network.interface', 'dump').catch(() => ({ interface: [] }))
      ]);
      const arp: typeof arpRows = [];
      for (const line of String(arpRes?.data || '').split('\n').slice(1)) {
        const c = line.trim().split(/\s+/);
        // c.length >= 6 guarantees indexes 0..5 exist.
        if (c.length >= 6) arp.push({ ip: c[0]!, flags: c[2]!, mac: c[3]!.toUpperCase(), dev: c[5]! });
      }
      arpRows = arp;
      const rts: typeof routes = [];
      for (const iface of dump?.interface ?? []) {
        for (const rt of iface?.route ?? []) {
          rts.push({ iface: iface.interface, target: `${rt.target}/${rt.mask ?? 0}`, gateway: rt.nexthop || 'direct' });
        }
      }
      routes = rts;
      error = '';
    } catch { error = 'Could not read neighbor/route tables.'; }
    finally { loading = false; }
  }

  function switchTab(t: Tab) {
    tab = t;
    error = '';
    if (t === 'syslog') loadSyslog();
    else if (t === 'dmesg') loadDmesg();
    else loadNeighbors();
  }

  $: filtered = entries.filter(
    (e) => e.priority <= maxLevel && (!query || e.msg.toLowerCase().includes(query.toLowerCase()))
  );
  $: filteredDmesg = dmesgLines.filter((l) => !query || l.toLowerCase().includes(query.toLowerCase()));

  async function copyVisible() {
    const text = tab === 'syslog'
      ? filtered.map((e) => `${formatClock(logTimeMs(e.time))} ${LOG_LEVELS[e.priority] ?? ''} ${e.msg}`).join('\n')
      : filteredDmesg.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch { /* clipboard blocked */ }
  }

  onMount(() => {
    loadSyslog();
    timer = setInterval(() => {
      if (tab === 'syslog' && follow && (typeof document === 'undefined' || !document.hidden)) loadSyslog();
    }, LOG_FOLLOW_MS);
  });
  onDestroy(() => clearInterval(timer));
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Live router messages, kernel log (dmesg), and ARP/routing tables.</p>
  </div>
</div>

<div class="seg">
  <button class:active={tab === 'syslog'} on:click={() => switchTab('syslog')}>System Log</button>
  <button class:active={tab === 'dmesg'} on:click={() => switchTab('dmesg')}>Kernel Log (dmesg)</button>
  <button class:active={tab === 'net'} on:click={() => switchTab('net')}>Routes &amp; ARP</button>
</div>

{#if tab === 'net'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h"><h2>Active Routes <span class="cnt-pill">{routes.length}</span></h2></div>
    <div style="overflow-x:auto"><table class="clients">
      <thead><tr><th>Interface</th><th>Destination</th><th>Gateway</th></tr></thead>
      <tbody>
        {#each routes as r}<tr style="cursor:default"><td><b>{r.iface}</b></td><td class="mono">{r.target}</td><td class="mono">{r.gateway}</td></tr>{/each}
        {#if !routes.length}<tr><td colspan="3" style="color:var(--muted);padding:18px">No active routes.</td></tr>{/if}
      </tbody>
    </table></div>
  </div>
  <div class="panel">
    <div class="panel-h"><h2>ARP Neighbor Table <span class="cnt-pill">{arpRows.length}</span></h2></div>
    <div style="overflow-x:auto"><table class="clients">
      <thead><tr><th>IP Address</th><th>MAC Address</th><th>Interface</th><th>State</th></tr></thead>
      <tbody>
        {#each arpRows as a}<tr style="cursor:default"><td class="mono">{a.ip}</td><td class="mono">{a.mac}</td><td class="mono">{a.dev}</td><td class="mono hint">{a.flags === '0x0' ? 'incomplete' : 'reachable'}</td></tr>{/each}
        {#if !arpRows.length}<tr><td colspan="4" style="color:var(--muted);padding:18px">ARP table empty.</td></tr>{/if}
      </tbody>
    </table></div>
  </div>
{:else}
  <div class="panel">
    <div class="panel-h" style="flex-wrap:wrap;gap:10px 12px">
      <h2>{tab === 'syslog' ? 'System Log' : 'Kernel Log'}</h2>
      <div class="log-tools">
        <input type="text" aria-label="Filter messages" bind:value={query} placeholder="Filter messages…" style="flex:1 1 160px;min-width:0" />
        {#if tab === 'syslog'}
          <select aria-label="Log level" bind:value={maxLevel} style="flex:0 1 auto">
            <option value={7}>All levels</option>
            <option value={4}>Warnings &amp; errors</option>
            <option value={3}>Errors only</option>
          </select>
          <label class="followlbl"><input type="checkbox" bind:checked={follow} /> Follow</label>
          <AutoRefreshBadge intervalMs={LOG_FOLLOW_MS} active={follow} updatedAt={lastLogAt} />
        {/if}
        <button class="btn sm" on:click={() => (tab === 'syslog' ? loadSyslog() : loadDmesg())}><Icon name="i-refresh" size={14} /> Refresh</button>
        <button class="btn sm" on:click={copyVisible}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>

    {#if loading}
      <div class="panel-b" style="color:var(--muted);text-align:center;padding:40px">Reading log…</div>
    {:else if error}
      <div class="panel-b" style="color:var(--crit)">{error}</div>
    {:else if tab === 'syslog'}
      <div class="logbox" bind:this={listEl}>
        {#each filtered as e}
          <div class="logrow">
            <span class="lt mono">{formatClock(logTimeMs(e.time))}</span>
            <span class="lvchip {logLevelClass(e.priority)}">{LOG_LEVELS[e.priority] ?? '—'}</span>
            <span class="lm mono">{e.msg}</span>
          </div>
        {/each}
        {#if !filtered.length}<div class="logrow" style="color:var(--muted)">No messages match.</div>{/if}
      </div>
      <div class="panel-b" style="padding:10px 16px;border-top:1px solid var(--line-soft)">
        <span class="hint">{filtered.length} of {entries.length} lines{follow ? ' · following' : ''}</span>
      </div>
    {:else}
      <div class="logbox">
        {#each filteredDmesg as line}
          <div class="logrow"><span class="lm mono">{line}</span></div>
        {/each}
        {#if !filteredDmesg.length}<div class="logrow" style="color:var(--muted)">No kernel log entries match.</div>{/if}
      </div>
    {/if}
  </div>
{/if}

<LuciMap maxWidth="none" rows={tab === 'syslog'
  ? [{ what: 'System daemon logs (logread)', luci: 'Status → System Log' }]
  : tab === 'dmesg'
  ? [{ what: 'Linux kernel ring buffer messages (dmesg)', luci: 'Status → System Log → Kernel Log' }]
  : [{ what: 'ARP neighbor cache & active IPv4 routing table', luci: 'Status → Routing', config: '/proc/net/arp' }]} />

<style>
  .log-tools { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-left: auto; flex: 1 1 320px; justify-content: flex-end; }
  .followlbl { display:flex; align-items:center; gap:6px; font-size:13.5px; color:var(--ink-dim); }
  @media (max-width: 640px) {
    .log-tools { flex: 1 0 100%; margin-left: 0; justify-content: flex-start; }
  }
</style>
