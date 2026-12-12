<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import TagInput from '../components/TagInput.svelte';
  import Modal from '../components/Modal.svelte';
  import { findActiveWanConflict, loadWan, saveWan, reconnectWan, testWanPing, getWanLive, type WanCfg } from '../lib/wan';
  import { cachedPublicIp, formatUptime, getDevices, getPublicIp, isPrivateIp, type WanStatus } from '../lib/net';
  import { isIpv4, isIpv6, isNetmask, isMac, isIntIn, formatSubnetRange } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { go, session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let cfg: WanCfg | null = null;
  let live: WanStatus | null = null;
  let publicIp: string | null = null;
  let publicIpBusy = false;
  async function lookupPublicIp() {
    publicIpBusy = true;
    try { publicIp = await getPublicIp(); } finally { publicIpBusy = false; }
  }
  let wanClash = '';
  let wanDevices: string[] = [];
  let orig = '';
  let reviewOpen = false;
  let reviewRows: { label: string; before: string; after: string }[] = [];

  const PROTO_LABEL: Record<string, string> = { dhcp: 'Automatic (DHCP)', static: 'Static IP', pppoe: 'PPPoE' };
  /** Before/after of every field the user changed (AGENTS.md §4: show the diff before applying). */
  function wanDiff(a: WanCfg, b: WanCfg) {
    const v = (x: string) => x.trim() || '—';
    const rows: { label: string; before: string; after: string }[] = [];
    const add = (label: string, x: string, y: string) => { if (x !== y) rows.push({ label, before: x, after: y }); };
    add('Connection type', PROTO_LABEL[a.proto] ?? a.proto, PROTO_LABEL[b.proto] ?? b.proto);
    add('DNS', a.peerdns ? "ISP's DNS" : v(a.dns), b.peerdns ? "ISP's DNS" : v(b.dns));
    if (b.proto === 'static' || a.proto === 'static') {
      add('IP address', v(a.ipaddr), v(b.ipaddr)); add('Subnet mask', v(a.netmask), v(b.netmask)); add('Gateway', v(a.gateway), v(b.gateway));
    }
    if (b.proto === 'pppoe' || a.proto === 'pppoe') {
      add('PPPoE username', v(a.username), v(b.username));
      if (a.password !== b.password) rows.push({ label: 'PPPoE password', before: a.password ? 'set' : '—', after: 'changed' });
    }
    add('WAN device', v(a.device), v(b.device)); add('ISP VLAN', v(a.vlanId), v(b.vlanId));
    add('Cloned MAC', v(a.macaddr), v(b.macaddr)); add('MTU', v(a.mtu), v(b.mtu));
    return rows;
  }
  function openReview() {
    if (!cfg) return;
    const bad = problem(cfg);
    if (bad) { toast(bad, 'error'); return; }
    reviewRows = orig ? wanDiff(JSON.parse(orig), cfg) : [];
    reviewOpen = true;
  }
  const WAN_PROTOS = [
    { v: 'dhcp', label: 'Automatic (DHCP)' },
    { v: 'pppoe', label: 'PPPoE' },
    { v: 'static', label: 'Static IP' }
  ];
  let loading = true;
  let error = '';
  let busy = false;
  let testing = false;
  let pingResult = '';
  let pingOk: boolean | null = null;

  async function load() {
    loading = true;
    try {
      const [c, lv, devs, clash] = await Promise.all([
        loadWan(),
        getWanLive().catch(() => null),
        getDevices().catch(() => []),
        findActiveWanConflict().catch(() => '')
      ]);
      cfg = c;
      live = lv;
      if (lv?.up && isPrivateIp(lv.ipv4)) {
        // Only reuse an explicit lookup; never contact a third-party service automatically.
        publicIp = cachedPublicIp() ?? publicIp;
      } else {
        publicIp = null;
      }
      wanClash = clash;
      wanDevices = Array.from(new Set([
        ...(c.device ? [c.device] : []),
        ...devs.map((d) => d.name).filter((n) => n && n !== 'lo')
      ]));
      orig = JSON.stringify(cfg);
      error = '';
    } catch { error = 'Could not read the internet configuration.'; }
    finally { loading = false; }
  }
  onMount(load);
  $: dirty = cfg ? JSON.stringify(cfg) !== orig : false;

  function problem(c: WanCfg): string {
    if (c.proto === 'static') {
      if (!isIpv4(c.ipaddr)) return 'Enter a valid IP address from your provider';
      if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
      if (!isIpv4(c.gateway)) return 'Enter a valid gateway address';
    }
    if (c.proto === 'pppoe' && !c.username.trim()) return 'Enter the PPPoE username from your provider';
    if (!c.peerdns) {
      const bad = c.dns.trim().split(/[\s,;]+/).filter(Boolean).find((d) => !isIpv4(d) && !isIpv6(d));
      if (bad) return `"${bad}" is not a valid DNS server address`;
    }
    if (c.vlanId.trim() && !isIntIn(c.vlanId, 1, 4094)) return 'ISP VLAN ID must be between 1 and 4094';
    if (c.macaddr.trim() && !isMac(c.macaddr)) return 'Cloned MAC must look like AA:BB:CC:DD:EE:FF';
    if (c.mtu.trim() && !isIntIn(c.mtu, 576, 9000)) return 'MTU must be between 576 and 9000';
    return '';
  }

  async function apply(): Promise<boolean> {
    if (!cfg) return false;
    const bad = problem(cfg);
    if (bad) { toast(bad, 'error'); return false; }
    busy = true;
    try {
      await saveWan(cfg);
      reviewOpen = false;
      const snap = JSON.stringify(cfg);
      orig = snap;
      startRollbackConfirm('Internet settings', { onKeep: () => { orig = snap; void load(); }, onRevert: load });
      return true;
    } catch (e: any) { toast(e?.message || 'Could not apply changes', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Internet (WAN) settings',
    isDirty: () => !$session.readOnly && dirty,
    save: apply,
    discard: () => { if (orig) cfg = JSON.parse(orig); }
  }));

  async function doReconnect() {
    busy = true;
    try {
      await reconnectWan(cfg?.iface);
      toast(`Reconnecting ${cfg?.iface || 'WAN'}…`, 'info');
      setTimeout(load, 2500);
    } catch { toast('Could not reconnect WAN', 'error'); }
    finally { busy = false; }
  }

  async function runTest() {
    testing = true;
    pingResult = '';
    pingOk = null;
    try {
      const res = await testWanPing('1.1.1.1');
      pingOk = res.ok;
      pingResult = res.output || (res.ok ? 'Internet reachable (1.1.1.1)' : 'No response');
    } catch {
      pingOk = false;
      pingResult = 'Could not run ping test on the router.';
    } finally {
      testing = false;
    }
  }
</script>

  <div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>How the router connects to your internet provider.</p></div>
</div>

{#if wanClash}
  <div class="caution" style="max-width:720px;margin-bottom:16px"><span><b>Subnet conflict:</b> {wanClash}</span></div>
{/if}

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:140px"></div></div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h" style="flex-wrap:wrap">
      <h2>{cfg?.wanDisabled ? 'Internet via LAN' : 'Live WAN Status'}</h2>
      {#if cfg?.iface && !cfg.wanDisabled}<span class="chip mono">{cfg.iface}</span>{/if}
      {#if live}
        <span class="statechip {live.up ? 'st-ok' : 'st-paused'}">{live.up ? 'Connected' : 'Disconnected'}</span>
      {/if}
      <div style="margin-left:auto;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn sm" on:click={runTest} disabled={testing}>{testing ? 'Testing…' : 'Test internet'}</button>
        {#if !$session.readOnly}
          {#if !cfg?.wanDisabled}<button class="btn sm" on:click={doReconnect} disabled={busy}>Reconnect</button>{/if}
        {/if}
      </div>
    </div>
    {#if live}
      <div class="panel-b">
        <div class="ro-box" style="width:100%">
          {#if live.up && isPrivateIp(live.ipv4) && publicIp !== live.ipv4}
            <div class="ro-row">
              <span class="ro-tag">Public IP</span>
              {#if publicIp}
                <span class="ro-val mono">{publicIp}</span>
              {:else}
                <span class="ro-val">
                  <button class="btn sm" type="button" on:click={lookupPublicIp} disabled={publicIpBusy}
                    title="Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.">
                    {publicIpBusy ? 'Looking up…' : 'Look up'}
                  </button>
                </span>
              {/if}
            </div>
          {/if}
          <div class="ro-row">
            <span class="ro-tag">IP address</span>
            <span class="ro-val mono">{live.ipv4 ? `${live.ipv4}${live.ipv4Mask != null ? `/${live.ipv4Mask}` : ''}` : '—'}</span>
          </div>
          <div class="ro-row">
            <span class="ro-tag">Subnet</span>
            <span class="ro-val mono">{live.ipv4 ? (formatSubnetRange(live.ipv4, live.ipv4Mask ?? 24) || '—') : '—'}</span>
          </div>
          <div class="ro-row">
            <span class="ro-tag">Gateway</span>
            <span class="ro-val mono">{live.gateway ?? '—'}</span>
          </div>
          <div class="ro-row">
            <span class="ro-tag">Active DNS</span>
            <span class="ro-val mono">{live.dns.join(', ') || '—'}</span>
          </div>
          <div class="ro-row">
            <span class="ro-tag">Uptime</span>
            <span class="ro-val mono">{formatUptime(live.uptimeSec)}</span>
          </div>
        </div>
      </div>
    {/if}
  </div>

  {#if pingResult}
    <div class="panel" style="max-width:720px;margin-bottom:16px">
      <div class="panel-h"><h2>Connectivity test</h2><span class="statechip {pingOk ? 'st-ok' : 'st-paused'}" style="margin-left:auto">{pingOk ? 'Reachable' : 'Failed'}</span></div>
      <div class="panel-b"><pre class="mono" style="margin:0;white-space:pre-wrap;font-size:12px">{pingResult}</pre></div>
    </div>
  {/if}

  {#if cfg.wanDisabled}
    <div class="panel" style="max-width:720px"><div class="panel-b">
      <p style="margin:0 0 8px"><b>The WAN port is turned off on this router.</b> It works as an access point and gets its internet through the LAN{live?.gateway ? ` from ${live.gateway}` : ''}.</p>
      <p class="hint" style="margin:0">To use this router's own internet connection again, change it back to Router mode in <button type="button" class="link-btn" on:click={() => go('hub-wifi', 'apmode')}>Operation Mode</button>.</p>
    </div></div>
  {:else}
  <div class="panel" style="max-width:720px"><div class="panel-b">
    {#if cfg.wifiUplink}
      <div class="top-banner" role="note" style="margin:0 0 12px">
        <span>This router gets its internet over Wi-Fi from <b>{cfg.wifiUplink}</b>. Change that network in <button type="button" class="link-btn" on:click={() => go('hub-wifi', 'extend')}>Extend Wi-Fi</button>; ISP VLAN, MAC cloning and PPPoE do not apply here.</span>
      </div>
    {/if}
    <div class="form-row"><div class="lbl">Connection type<Help text="DHCP = automatic (most cable/fiber). PPPoE = DSL/fiber with ISP login. Static = fixed IP from your ISP." /></div>
      <div class="ctl"><select bind:value={cfg.proto} disabled={$session.readOnly}>
        {#each WAN_PROTOS.filter((p) => !cfg?.wifiUplink || p.v !== 'pppoe') as p}<option value={p.v}>{p.label}</option>{/each}
        {#if cfg.proto && !WAN_PROTOS.some((p) => p.v === cfg?.proto)}<option value={cfg.proto}>{cfg.proto}</option>{/if}
      </select></div></div>

    {#if cfg.proto === 'pppoe'}
      <div class="form-row"><div class="lbl">Username<Help text="The PPPoE sign-in name from your ISP." /></div><div class="ctl"><input type="text" bind:value={cfg.username} style="width:min(300px,100%);min-width:0" disabled={$session.readOnly} /></div></div>
      <div class="form-row"><div class="lbl">Password</div><div class="ctl"><PasswordInput bind:value={cfg.password} style="width:min(300px,100%);min-width:0" disabled={$session.readOnly} /></div></div>
    {:else if cfg.proto === 'static'}
      <div class="form-row"><div class="lbl">IP address</div><div class="ctl"><input type="text" bind:value={cfg.ipaddr} placeholder="203.0.113.42" disabled={$session.readOnly} /></div></div>
      <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" bind:value={cfg.netmask} disabled={$session.readOnly} /></div></div>
      {#if isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask)}
        <div class="form-row"><div class="lbl">Subnet range</div><div class="ctl"><span class="mono hint">{formatSubnetRange(cfg.ipaddr, cfg.netmask)}</span></div></div>
      {/if}
      <div class="form-row"><div class="lbl">Gateway</div><div class="ctl"><input type="text" bind:value={cfg.gateway} placeholder="203.0.113.1" disabled={$session.readOnly} /></div></div>
    {/if}

    <div class="form-row"><div class="lbl">Use ISP's DNS<Help text="On: use your ISP's DNS. Off: enter your own (e.g. 1.1.1.1 9.9.9.9)." /></div>
      <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.peerdns} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
    {#if !cfg.peerdns}
      <div class="form-row"><div class="lbl">DNS servers<Help text="Add one or more IPv4 or IPv6 DNS servers (e.g. 1.1.1.1, 9.9.9.9)." /></div><div class="ctl"><TagInput bind:value={cfg.dns} sep=" " placeholder="1.1.1.1" validate={(d) => isIpv4(d) || isIpv6(d)} disabled={$session.readOnly} /></div></div>
    {/if}

    <details class="adv" style="margin-top:8px">
      <summary>{cfg.wifiUplink ? 'Advanced WAN (MTU)' : 'Advanced WAN (ISP VLAN, MAC Clone, MTU)'}</summary>
      <div class="advb">
        {#if !cfg.wifiUplink}
        <div class="form-row"><div class="lbl">WAN device<Help text="Physical Ethernet or DSA port used for this WAN connection." /></div>
          <div class="ctl">
            {#if wanDevices.length}
              <select class="mono" bind:value={cfg.device} disabled={$session.readOnly}>
                {#each wanDevices as dev}<option value={dev}>{dev}</option>{/each}
              </select>
            {:else}
              <input type="text" class="mono" bind:value={cfg.device} placeholder="eth1" disabled={$session.readOnly} />
            {/if}
          </div></div>
        <div class="form-row"><div class="lbl">ISP VLAN ID (802.1Q)<Help text="Required by some fiber ISPs (e.g. 10, 35, 100, 835). Leave blank if not required." /></div>
          <div class="ctl"><input type="text" bind:value={cfg.vlanId} placeholder="none" style="min-width:100px" disabled={$session.readOnly} /><span class="hint">on {cfg.device || 'wan device'}</span></div></div>
        <div class="form-row"><div class="lbl">Clone MAC address<Help text="Use a specific MAC address if your ISP locks service to your old router's MAC." /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={cfg.macaddr} placeholder="default hardware MAC" style="width:min(260px,100%);min-width:0" disabled={$session.readOnly} /></div></div>
        {/if}
        <div class="form-row" style="border:0"><div class="lbl">MTU<Help text="Maximum packet size (1500 standard, 1492 typical PPPoE). Leave blank for default." /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={cfg.mtu} placeholder="1500" style="min-width:100px" disabled={$session.readOnly} /></div></div>
      </div>
    </details>

    {#if !$session.readOnly}
      <div class="form-actions"><button class="btn primary" on:click={openReview} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
    {/if}
  </div></div>
  {/if}

  <LuciMap maxWidth="720px" rows={[
    { what: 'Connection type (DHCP / PPPoE / Static IP) & custom DNS servers', luci: `Network → Interfaces → ${cfg.iface || 'wan'} → Edit`, config: '/etc/config/network' },
    { what: 'ISP VLAN ID (802.1Q), cloned MAC address & MTU', luci: 'Network → Interfaces → Devices → [WAN device] → Configure', config: '/etc/config/network' }
  ]} />
{/if}

<Modal
  open={reviewOpen}
  title="Review internet changes"
  confirmLabel="Apply with rollback timer"
  {busy}
  onConfirm={async () => { await apply(); }}
  onCancel={() => { reviewOpen = false; }}
>
  <div class="ro-box" style="width:100%;margin-bottom:10px">
    {#each reviewRows as d}
      <div class="ro-row"><span class="ro-tag">{d.label}</span><span class="ro-val mono">{d.before} → {d.after}</span></div>
    {/each}
  </div>
  <p class="hint" style="margin:0">The internet connection restarts. If the router becomes unreachable, it restores the previous settings automatically.</p>
</Modal>
