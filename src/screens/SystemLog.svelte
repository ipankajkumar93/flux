<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { copyText } from '../lib/clipboard';
  import { toast } from '../lib/toast';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { pickTab } from '../lib/subTabs';
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { InterfaceDump, callChecked, readFileText } from '../lib/schemas';
  import { execFile } from '../lib/exec';
  import { getLog, LOG_LEVELS, logLevelClass, logTimeMs, formatClock, type LogEntry } from '../lib/net';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  /** Poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
  const LOG_FOLLOW_MS = 3000;

  type Tab = 'system-log' | 'kernel-log' | 'routes-arp';
  const tab = $derived(pickTab<Tab>($subPath[0], ['system-log', 'kernel-log', 'routes-arp']));

  let entries = $state<LogEntry[]>([]);
  let dmesgLines = $state<string[]>([]);
  let arpRows: { ip: string; mac: string; dev: string; flags: string }[] = $state([]);
  let routes: { iface: string; target: string; gateway: string }[] = $state([]);

  let loading = $state(true);
  let error = $state('');
  let query = $state('');
  let maxLevel = $state(7);
  let follow = $state(true);
  let copied = $state(false);
  let lastLogAt = $state(0);
  let listEl = $state<HTMLDivElement>();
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
    } catch { error = tr('systemLog.couldNotReadTheSystem', 'Could not read the system log from the router.'); }
    finally { loading = false; logInFlight = false; }
  }

  async function loadDmesg() {
    loading = true;
    try {
      // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/bin/dmesg","params":[]}]}'
      const r = await execFile('/bin/dmesg', [], { retries: 0 }).catch(() => execFile('dmesg', [], { retries: 0 }));
      dmesgLines = r.stdout.split('\n').filter(Boolean).slice(-300);
      error = '';
    } catch { error = tr('systemLog.couldNotReadKernelLog', 'Could not read kernel log (dmesg).'); }
    finally { loading = false; }
  }

  async function loadNeighbors() {
    loading = true;
    try {
      const [arpRes, dump] = await Promise.all([
        readFileText('/proc/net/arp').catch(() => ''),
        callChecked(InterfaceDump, 'network.interface', 'dump').catch(() => ({ interface: [] }))
      ]);
      const arp: typeof arpRows = [];
      for (const line of arpRes.split('\n').slice(1)) {
        const c = line.trim().split(/\s+/);
        // c.length >= 6 guarantees indexes 0..5 exist.
        if (c.length >= 6) arp.push({ ip: c[0]!, flags: c[2]!, mac: c[3]!.toUpperCase(), dev: c[5]! });
      }
      arpRows = arp;
      const rts: typeof routes = [];
      for (const iface of dump.interface) {
        for (const rt of iface.route) {
          rts.push({ iface: iface.interface ?? '', target: `${rt.target}/${rt.mask ?? 0}`, gateway: rt.nexthop || 'direct' });
        }
      }
      routes = rts;
      error = '';
    } catch { error = tr('systemLog.couldNotReadNeighborRoute', 'Could not read neighbor/route tables.'); }
    finally { loading = false; }
  }

  /** The open tab again: read it anew. Another one: the effect below reads it. */
  const switchTab = (t: Tab) => (t === tab ? readTab(t) : goSub(t === 'system-log' ? [] : [t]));
  $effect(() => {
    const t = tab;
    untrack(() => readTab(t));
  });
  function readTab(t: Tab) {
    error = '';
    if (t === 'system-log') loadSyslog();
    else if (t === 'kernel-log') loadDmesg();
    else loadNeighbors();
  }

  let filtered = $derived(entries.filter(
    (e) => e.priority <= maxLevel && (!query || e.msg.toLowerCase().includes(query.toLowerCase()))
  ));
  let filteredDmesg = $derived(dmesgLines.filter((l) => !query || l.toLowerCase().includes(query.toLowerCase())));

  async function copyVisible() {
    const text = tab === 'system-log'
      ? filtered.map((e) => `${formatClock(logTimeMs(e.time))} ${LOG_LEVELS[e.priority] ?? ''} ${e.msg}`).join('\n')
      : filteredDmesg.join('\n');
    if (await copyText(text)) {
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } else {
      toast(tr('systemLog.copyIsBlockedByThe', 'Copy is blocked by the browser. Select the log text and copy it manually.'), 'info');
    }
  }

  onMount(() => {
    timer = setInterval(() => {
      if (tab === 'system-log' && follow && (typeof document === 'undefined' || !document.hidden)) loadSyslog();
    }, LOG_FOLLOW_MS);
  });
  onDestroy(() => clearInterval(timer));
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('systemLog.liveRouterMessagesKernelLog', 'Live router messages, kernel log (dmesg), and ARP/routing tables.')}</p>
  </div>
</div>

<div class="seg" use:tabStrip>
  <button class:active={tab === 'system-log'} onclick={() => switchTab('system-log')}>{tr('systemLog.systemLog', 'System Log')}</button>
  <button class:active={tab === 'kernel-log'} onclick={() => switchTab('kernel-log')}>{tr('systemLog.kernelLogDmesg', 'Kernel Log (dmesg)')}</button>
  <button class:active={tab === 'routes-arp'} onclick={() => switchTab('routes-arp')}>{tr('systemLog.routesArp', 'Routes & ARP')}</button>
</div>

{#if tab === 'routes-arp'}
  <div class="panel u-mb-16">
    <div class="panel-h"><h2>{tr('systemLog.activeRoutes', 'Active Routes')} <span class="cnt-pill">{routes.length}</span></h2></div>
    <div class="u-ox-auto"><table class="clients">
      <thead><tr><th>{tr('common.interface', 'Interface')}</th><th>{tr('systemLog.destination', 'Destination')}</th><th>{tr('common.gateway', 'Gateway')}</th></tr></thead>
      <tbody>
        {#each routes as r, ki (ki)}<tr class="u-cursor-default"><td><b>{r.iface}</b></td><td class="mono">{r.target}</td><td class="mono">{r.gateway}</td></tr>{/each}
        {#if !routes.length}<tr><td colspan="3" class="u-c-muted u-p-18">{tr('systemLog.noActiveRoutes', 'No active routes.')}</td></tr>{/if}
      </tbody>
    </table></div>
  </div>
  <div class="panel">
    <div class="panel-h"><h2>{tr('systemLog.arpNeighborTable', 'ARP Neighbor Table')} <span class="cnt-pill">{arpRows.length}</span></h2></div>
    <div class="u-ox-auto"><table class="clients">
      <thead><tr><th>{tr('common.ipAddress2', 'IP Address')}</th><th>{tr('systemLog.macAddress', 'MAC Address')}</th><th>{tr('common.interface', 'Interface')}</th><th>{tr('systemLog.state', 'State')}</th></tr></thead>
      <tbody>
        {#each arpRows as a, ki (ki)}<tr class="u-cursor-default"><td class="mono">{a.ip}</td><td class="mono">{a.mac}</td><td class="mono">{a.dev}</td><td class="mono hint">{a.flags === '0x0' ? tr('systemLog.incomplete', 'incomplete') : tr('systemLog.reachable', 'reachable')}</td></tr>{/each}
        {#if !arpRows.length}<tr><td colspan="4" class="u-c-muted u-p-18">{tr('systemLog.arpTableEmpty', 'ARP table empty.')}</td></tr>{/if}
      </tbody>
    </table></div>
  </div>
{:else}
  <div class="panel">
    <div class="panel-h u-flex-wrap u-gap-10-12">
      <h2>{tab === 'system-log' ? tr('systemLog.systemLog', 'System Log') : tr('systemLog.kernelLog', 'Kernel Log')}</h2>
      <div class="log-tools">
        <input type="text" aria-label={tr('systemLog.filterMessages2', 'Filter messages')} bind:value={query} placeholder={tr('systemLog.filterMessages', 'Filter messages…')} class="u-flex-1-1-160 u-min-w-0" />
        {#if tab === 'system-log'}
          <select aria-label={tr('systemLog.logLevel', 'Log level')} bind:value={maxLevel} class="u-flex-0-1-auto">
            <option value={7}>{tr('systemLog.allLevels', 'All levels')}</option>
            <option value={4}>{tr('systemLog.warningsErrors', 'Warnings & errors')}</option>
            <option value={3}>{tr('systemLog.errorsOnly', 'Errors only')}</option>
          </select>
          <label class="followlbl"><input type="checkbox" bind:checked={follow} /> {tr('systemLog.follow', 'Follow')}</label>
          <AutoRefreshBadge intervalMs={LOG_FOLLOW_MS} active={follow} updatedAt={lastLogAt} />
        {/if}
        <button class="btn sm" onclick={() => (tab === 'system-log' ? loadSyslog() : loadDmesg())}><Icon name="i-refresh" size={14} /> {tr('common.refresh', 'Refresh')}</button>
        <button class="btn sm" onclick={copyVisible}>{copied ? tr('systemLog.copied', 'Copied') : tr('common.copy', 'Copy')}</button>
      </div>
    </div>

    {#if loading}
      <div class="panel-b u-c-muted u-text-center u-p-40">{tr('systemLog.readingLog', 'Reading log…')}</div>
    {:else if error}
      <div class="panel-b u-c-crit-text">{error}</div>
    {:else if tab === 'system-log'}
      <div class="logbox" bind:this={listEl}>
        {#each filtered as e, ki (ki)}
          <div class="logrow">
            <span class="lt mono">{formatClock(logTimeMs(e.time))}</span>
            <span class="lvchip {logLevelClass(e.priority)}">{LOG_LEVELS[e.priority] ?? '—'}</span>
            <span class="lm mono">{e.msg}</span>
          </div>
        {/each}
        {#if !filtered.length}<div class="logrow u-c-muted">{tr('systemLog.noMessagesMatch', 'No messages match.')}</div>{/if}
      </div>
      <div class="panel-b u-p-10-16 u-border-top-1-solid-line-soft">
        <span class="hint">{tr('systemLog.ofLines', '{count} of {count2} lines{v}', { count: filtered.length, count2: entries.length, v: follow ? ' · following' : '' })}</span>
      </div>
    {:else}
      <div class="logbox">
        {#each filteredDmesg as line, ki (ki)}
          <div class="logrow"><span class="lm mono">{line}</span></div>
        {/each}
        {#if !filteredDmesg.length}<div class="logrow u-c-muted">{tr('systemLog.noKernelLogEntriesMatch', 'No kernel log entries match.')}</div>{/if}
      </div>
    {/if}
  </div>
{/if}

<LuciMap maxWidth="none" rows={tab === 'system-log'
  ? [{ what: 'System daemon logs (logread)', luci: 'Status → System Log' }]
  : tab === 'kernel-log'
  ? [{ what: 'Linux kernel ring buffer messages (dmesg)', luci: 'Status → System Log → Kernel Log' }]
  : [{ what: 'ARP neighbor cache & active IPv4 routing table', luci: 'Status → Routing', config: '/proc/net/arp' }]} />

<style>
  .log-tools { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-left: auto; flex: 1 1 320px; justify-content: flex-end; }
  .followlbl { display:flex; align-items:center; gap:6px; font-size:13.5px; color:var(--ink-dim); }
  @media (max-width: 640px) {
    .log-tools { flex: 1 0 100%; margin-left: 0; justify-content: flex-start; }
  }
</style>
