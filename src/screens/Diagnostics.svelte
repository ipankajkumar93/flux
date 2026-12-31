<script lang="ts">
  import { untrack } from 'svelte';
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import { DIAG_TARGETS, TIMEOUT_MS } from '../lib/defaults';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { pickTab } from '../lib/subTabs';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import ConnectionCheck from '../components/ConnectionCheck.svelte';
  import { execFile, type ExecResult } from '../lib/exec';
  import { isHostnameOrIp } from '../lib/validate';
  import { toast } from '../lib/toast';

  type Tool = 'ping' | 'traceroute' | 'nslookup';
  // The connection check is the first tool; the other three run one command each.
  const view = $derived(pickTab($subPath[0], ['connection-check', 'ping', 'traceroute', 'dns-lookup'] as const));
  let tool: Tool = $state('ping');
  let target = $state('openwrt.org');
  let busy = $state(false);
  let output = $state('');
  let exitCode = $state<number | null>(null);

  const TOOL_META: Record<Tool, {
    title: string;
    desc: string;
    label: string;
    placeholder: string;
    cta: string;
    presets: string[];
  }> = {
    ping: {
      title: 'Ping Test',
      desc: 'Sends 4 echo packets from your router to check reachability and latency (ms).',
      label: 'Target host or IP',
      placeholder: `${DIAG_TARGETS.ip[0]} or ${DIAG_TARGETS.host}`,
      cta: 'Run Ping',
      presets: [...DIAG_TARGETS.ip, DIAG_TARGETS.host]
    },
    traceroute: {
      title: 'Traceroute Path',
      desc: 'Maps every router hop between your router and the destination (up to 15 hops).',
      label: 'Destination host or IP',
      placeholder: `${DIAG_TARGETS.host} or ${DIAG_TARGETS.ip[1]}`,
      cta: 'Run Traceroute',
      presets: [DIAG_TARGETS.host, ...DIAG_TARGETS.ip]
    },
    nslookup: {
      title: 'DNS Lookup',
      desc: 'Queries your router’s configured DNS server to resolve a domain name to IP addresses.',
      label: 'Domain or hostname',
      placeholder: 'example.com',
      cta: 'Run DNS Lookup',
      presets: ['openwrt.org', 'one.one.one.one', 'dns.google']
    }
  };

  $effect.pre(() => {
    const v = view;
    untrack(() => (v === 'connection-check' ? undefined : prepareTool(v === 'dns-lookup' ? 'nslookup' : v)));
  });

  function prepareTool(next: Tool) {
    if (tool === next) return;
    tool = next;
    output = '';
    exitCode = null;
    if (next === 'nslookup' && /^\d+\.\d+\.\d+\.\d+$/.test(target.trim())) {
      target = 'openwrt.org';
    }
  }

  let meta = $derived(TOOL_META[tool]);

  async function run() {
    const t = target.trim();
    if (!isHostnameOrIp(t)) {
      toast(tr('diagnostics.enterAValidHostnameOr', 'Enter a valid hostname or IP address (no spaces or special characters)'), 'error');
      return;
    }
    busy = true;
    output = `Running ${tool} ${t}…`;
    exitCode = null;
    try {
      const cmdMap: Record<Tool, { cmds: string[]; params: string[] }> = {
        // -W 2: without it BusyBox waits 10 s more for an answer after the last packet, whatever -w says (DIAG-02).
        ping: { cmds: ['/bin/ping', '/usr/bin/ping', 'ping'], params: ['-c', '4', '-W', '2', '-w', '6', t] },
        // -q 1 -w 1 keeps worst-case runtime to ~15 s (under rpcd's timeout), avoiding orphan processes on unreachable hosts (DIAG-02).
        traceroute: { cmds: ['/usr/bin/traceroute', '/bin/traceroute', 'traceroute'], params: ['-m', '15', '-q', '1', '-w', '1', t] },
        nslookup: { cmds: ['/usr/bin/nslookup', '/bin/nslookup', 'nslookup'], params: [t] }
      };
      const spec = cmdMap[tool];
      let r: ExecResult | null = null;
      let lastErr: unknown = null;
      for (const cmd of spec.cmds) {
        try {
          // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/bin/ping","params":["-c","4","-W","2","-w","6","openwrt.org"]}]}'
          r = await execFile(cmd, spec.params, { timeoutMs: TIMEOUT_MS.diagnostics, retries: 0 });
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!r) throw lastErr ?? new Error(tr('diagnostics.toolNotInstalledOrNot', 'Tool not installed or not permitted in rpcd ACL'));
      exitCode = r.code ?? -1; // no exit status is not success
      output = [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || 'Completed with no output.';
    } catch (e) {
      exitCode = 1;
      output = `Could not run ${tool}: ${errorText(e, tr('diagnostics.commandUnavailable', 'command unavailable'))}`;
      toast(tr('diagnostics.failed', '{tool} failed', { tool }), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('diagnostics.testInternetReachabilityTraceNetwork', 'Test internet reachability, trace network hops, and check DNS resolution directly from your router.')}</p>
  </div>
</div>

<div class="seg" role="tablist" aria-label={tr('diagnostics.diagnosticTool', 'Diagnostic tool')}>
  <button type="button" role="tab" aria-selected={view === 'connection-check'} class:active={view === 'connection-check'} onclick={() => goSub([])}>{tr('conncheck.title', 'Connection check')}</button>
  <button type="button" role="tab" aria-selected={view === 'ping'} class:active={view === 'ping'} onclick={() => goSub(['ping'])}>{tr('diagnostics.ping', 'Ping')}</button>
  <button type="button" role="tab" aria-selected={view === 'traceroute'} class:active={view === 'traceroute'} onclick={() => goSub(['traceroute'])}>{tr('diagnostics.traceroute', 'Traceroute')}</button>
  <button type="button" role="tab" aria-selected={view === 'dns-lookup'} class:active={view === 'dns-lookup'} onclick={() => goSub(['dns-lookup'])}>{tr('diagnostics.dnsLookup', 'DNS Lookup')}</button>
</div>

<div class="panel u-max-w-780">
  <div class="panel-h"><h2>{view === 'connection-check' ? tr('conncheck.title', 'Connection check') : meta.title}</h2></div>
  <!-- kept mounted (hidden) so a result survives switching to another tool and back -->
  <div class="panel-b" hidden={view !== 'connection-check'}><ConnectionCheck /></div>
  <div class="panel-b" hidden={view === 'connection-check'}>
    {#key tool}
      <div class="page-enter">
        <p class="hint u-m-0-0-10">{meta.desc}</p>

        <div class="form-row">
          <div class="lbl">{meta.label}<Help text={tr('diagnostics.validatedStrictlyAgainstSafeHostname', 'Validated strictly against safe hostname/IP characters before running on the router.')} /></div>
          <div class="ctl u-flex-column u-items-stretch u-gap-8 u-w-100p">
            <div class="u-flex u-gap-10 u-flex-wrap">
              <input type="text" class="mono u-flex-1-1-180 u-min-w-0" bind:value={target} aria-label={meta.label} placeholder={meta.placeholder}
                disabled={busy}
                onkeydown={(e) => { if (e.key === 'Enter') run(); }} />
              <button class="btn primary" type="button" onclick={run} disabled={busy || !target.trim()}>{busy ? tr('diagnostics.running', 'Running…') : meta.cta}</button>
            </div>
            <div class="u-flex u-gap-6 u-flex-wrap">
              {#each meta.presets as p, ki (ki)}
                <button class="btn sm" type="button" disabled={busy} onclick={() => (target = p)}>{p}</button>
              {/each}
            </div>
          </div>
        </div>
      </div>
    {/key}

    {#if output}
      <div class="u-flex u-items-center u-justify-space-between u-mb-6">
        <span class="hint">{tr('diagnostics.output', 'Output')}</span>
        {#if exitCode !== null}
          <span class="statechip {exitCode === 0 ? 'st-ok' : 'st-paused'}">{exitCode === 0 ? tr('diagnostics.success', 'Success') : `Exit ${exitCode}`}</span>
        {/if}
      </div>
      <pre class="diag-out mono">{output}</pre>
    {/if}
  </div>
</div>

<LuciMap maxWidth="740px" rows={[
  { what: 'Ping, Traceroute & NSLookup network utilities (read-only tests)', luci: 'Network → Diagnostics' }
]} />

<style>
  .diag-out {
    white-space: pre-wrap;
    word-break: break-word;
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 14px;
    margin: 0;
    font-size: 13.5px;
    max-height: 360px;
    overflow: auto;
  }
</style>
