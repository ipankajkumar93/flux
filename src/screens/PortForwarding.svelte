<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadPortForwards, addPortForward, savePortForward, deletePortForward, describePortForward, type PortFwd
  } from '../lib/firewall';
  import { getWan, getClients, type Client } from '../lib/net';
  import { isIpv4, isPortOrRange } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { startRollbackConfirm } from '../lib/confirm';
  import Modal from '../components/Modal.svelte';

  let rules: PortFwd[] = [];
  let wanIp = '';
  let clients: Client[] = [];
  let loading = true;
  let error = '';
  let busy = false;
  let formOpen = false;
  let editId: string | null = null;

  const PRESETS = [
    { id: 'mc', label: 'Minecraft', port: '25565', proto: 'tcp' },
    { id: 'ssh', label: 'SSH', port: '22', proto: 'tcp' },
    { id: 'web', label: 'Web (HTTPS)', port: '443', proto: 'tcp' },
    { id: 'plex', label: 'Plex Media', port: '32400', proto: 'tcp' },
    { id: 'game', label: 'Game console', port: '3074', proto: 'tcp udp' },
    { id: 'remote', label: 'Remote desktop', port: '3389', proto: 'tcp' },
    { id: 'custom', label: 'Custom', port: '', proto: 'tcp' }
  ];
  let preset = 'mc';
  let name = 'Minecraft';
  let proto = 'tcp';
  let port = '25565';
  let destPort = '25565';
  let destIp = '';
  let srcIp = '';
  let reflection = true;
  let formOrig = '';
  let reviewOpen = false;
  let reviewLines: string[] = [];
  let removeTarget: PortFwd | null = null;

  function formSnap() {
    return JSON.stringify({ name, proto, port, destPort, destIp, srcIp, reflection });
  }

  async function load() {
    loading = true;
    try {
      const [r, w, c] = await Promise.all([
        loadPortForwards(),
        getWan().catch(() => ({ ipv4: null }) as any),
        getClients().catch(() => [])
      ]);
      rules = r; wanIp = w?.ipv4 ?? ''; clients = c; error = '';
    } catch { error = 'Could not read the firewall configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  function pickPreset(p: (typeof PRESETS)[number]) {
    preset = p.id;
    if (p.id !== 'custom') {
      name = p.label; proto = p.proto; port = p.port; destPort = p.port;
    }
  }
  function openNew() {
    editId = null;
    pickPreset(PRESETS[0]);
    destIp = ''; srcIp = ''; reflection = true;
    formOpen = true;
    formOrig = formSnap();
  }
  function openEdit(r: PortFwd) {
    editId = r.id;
    preset = 'custom';
    name = r.name; proto = r.proto; port = r.port; destPort = r.destPort || r.port;
    destIp = r.destIp; srcIp = r.srcIp; reflection = r.reflection;
    formOpen = true;
    formOrig = formSnap();
  }
  const protoLabel = (p: string) => (p === 'tcp udp' ? 'TCP/UDP' : p.toUpperCase());
  const deviceName = (ip: string) => clients.find((c) => c.ip === ip)?.name ?? ip;

  function formProblem(): string {
    if (!destIp) return 'Choose a device';
    if (!isPortOrRange(port)) return 'Enter a valid external port (1–65535 or a-b)';
    if (destPort.trim() && !isPortOrRange(destPort)) return 'Enter a valid internal port';
    if (!isIpv4(destIp)) return 'Device address must be a valid IPv4 address';
    if (srcIp.trim() && !isIpv4(srcIp.split('/')[0])) return 'Source IP must be a valid IPv4 address';
    return '';
  }
  function payload() {
    return {
      name: name.trim() || 'Service',
      proto,
      port: port.trim(),
      destPort: destPort.trim() || port.trim(),
      destIp: destIp.trim(),
      srcIp: srcIp.trim(),
      reflection
    };
  }

  /** Validate, then show what will be opened before anything is committed. */
  function save(): Promise<boolean> {
    const bad = formProblem();
    if (bad) { toast(bad, 'error'); return Promise.resolve(false); }
    const next = payload();
    const lines = [`${next.name}: ${describePortForward(next, wanIp, deviceName(next.destIp))}`];
    if (editId) {
      const cur = rules.find((x) => x.id === editId);
      if (cur) lines.unshift(`Before: ${describePortForward(cur, wanIp, deviceName(cur.destIp))}`);
      lines[lines.length - 1] = 'After: ' + lines[lines.length - 1];
    }
    reviewLines = lines;
    reviewOpen = true;
    return Promise.resolve(false);
  }

  async function commitSave(): Promise<boolean> {
    const bad = formProblem();
    if (bad) { toast(bad, 'error'); return false; }
    busy = true;
    try {
      const p = payload();
      if (editId) {
        const cur = rules.find((x) => x.id === editId);
        await savePortForward({ ...p, id: editId, enabled: cur?.enabled ?? true });
        toast('Port forward updated');
      } else {
        await addPortForward(p);
        toast('Opened access to ' + deviceName(destIp));
      }
      formOpen = false; editId = null; formOrig = ''; reviewOpen = false;
      startRollbackConfirm('Port forward', { onKeep: load, onRevert: load });
      await load();
      return true;
    } catch { toast('Could not save port forward', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Port Forwarding rule',
    isDirty: () => !$session.readOnly && formOpen && Boolean(formOrig && formSnap() !== formOrig),
    save: commitSave,
    discard: () => { formOpen = false; editId = null; formOrig = ''; }
  }));

  async function toggle(r: PortFwd) {
    busy = true;
    const want = !r.enabled;
    try {
      r.enabled = want; await savePortForward(r); rules = rules; toast(want ? 'Access opened' : 'Access paused');
      startRollbackConfirm(want ? 'Port forward resumed' : 'Port forward paused', { onKeep: load, onRevert: load });
    }
    catch { r.enabled = !want; rules = rules; toast('Could not change access', 'error'); }
    finally { busy = false; }
  }
  async function remove(r: PortFwd) {
    busy = true;
    removeTarget = null;
    try {
      await deletePortForward(r.id); toast('Access removed', 'info');
      startRollbackConfirm('Port forward removed', { onKeep: load, onRevert: load });
      await load();
    }
    catch { toast('Could not remove', 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">Security &amp; Firewall</div><h1>Port Forwarding</h1><p>Let people on the internet reach a game server, camera, or app in your home.</p></div>
  {#if !$session.readOnly}
    <button class="btn primary" on:click={() => (formOpen ? (formOpen = false) : openNew())}>+ Open access</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:10px"><div class="skel" style="height:46px"></div><div class="skel" style="height:46px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-ink);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  {#if formOpen}
    <div class="panel" style="max-width:740px;margin-bottom:18px">
      <div class="panel-h"><h2>{editId ? 'Edit port forward' : 'Open access'}</h2></div>
      <div class="panel-b">
        {#if !editId}
          <p style="margin:0 0 10px;color:var(--ink-dim);font-size:13px">Pick an app preset or Custom:</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
            {#each PRESETS as p}
              <button class="btn sm" style={preset === p.id ? 'border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);background:var(--accent-soft);color:var(--accent-deep)' : ''} on:click={() => pickPreset(p)}>{p.label}</button>
            {/each}
          </div>
        {/if}
        <div class="form-row"><div class="lbl">Rule name</div><div class="ctl"><input type="text" bind:value={name} style="width:min(280px,100%);min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div></div>
        <div class="form-row"><div class="lbl">Target device<Help text="The local device receiving incoming connections." /></div>
          <div class="ctl"><select bind:value={destIp}><option value="">Choose a device…</option>{#each clients as c}<option value={c.ip}>{c.name} ({c.ip})</option>{/each}</select>
            <span class="hint">or</span><input type="text" class="mono" bind:value={destIp} placeholder="192.168.1.x" style="width:min(180px,100%);min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div>
        </div>
        <div class="form-row"><div class="lbl">External → Internal port<Help text="External port is what the internet connects to; internal port is what the device listens on (usually the same)." /></div>
          <div class="ctl">
            <input type="text" class="mono" bind:value={port} placeholder="External (e.g. 443)" style="flex:0 1 110px;min-width:84px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
            <span class="hint">→</span>
            <input type="text" class="mono" bind:value={destPort} placeholder="Internal" style="flex:0 1 110px;min-width:84px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
            <select bind:value={proto}><option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp udp">TCP/UDP</option></select>
          </div>
        </div>
        <details class="adv" style="margin-top:4px">
          <summary>Advanced options</summary>
          <div class="advb">
            <div class="form-row"><div class="lbl">Allow only from IP<Help text="Optional: restrict access so only a specific remote IP can connect." /></div><div class="ctl"><input type="text" class="mono" bind:value={srcIp} placeholder="Anyone (optional)" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div></div>
            <div class="form-row" style="border:0"><div class="lbl">NAT Loopback (Reflection)<Help text="Lets devices inside your home reach your public IP/domain using this forward." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={reflection} /><span class="track"></span><span class="knob"></span></label></div></div>
          </div>
        </details>
        <div class="form-actions"><button class="btn" on:click={() => (formOpen = false)}>Cancel</button><button class="btn primary" on:click={save} disabled={busy}>{editId ? 'Save changes' : 'Open access'}</button></div>
      </div>
    </div>
  {/if}

  <div class="panel" style="max-width:860px">
    <div class="panel-h">
      <h2>Configured Port Forwards</h2>
      <span class="statechip {rules.some((r) => r.enabled) ? 'st-ok' : 'st-sched'}">{rules.filter((r) => r.enabled).length} active</span>
    </div>
    <div class="panel-b" style="padding:12px">
      {#each rules as r}
        <div class="devrow2" style="cursor:default">
          <span class="ic"><Icon name="i-port" size={20} /></span>
          <span class="dn">
            <b>{r.name || deviceName(r.destIp)} <span class="statechip {r.enabled ? 'st-ok' : 'st-paused'}" style="margin-left:6px">{r.enabled ? 'Active' : 'Paused'}</span></b>
            <small>{wanIp || 'wan'}:{r.port} → {deviceName(r.destIp)}{r.destPort && r.destPort !== r.port ? `:${r.destPort}` : ''} · {protoLabel(r.proto)}{r.srcIp ? ` · from ${r.srcIp}` : ''}</small>
          </span>
          {#if !$session.readOnly}
            <label class="toggle"><input type="checkbox" checked={r.enabled} on:change={() => toggle(r)} /><span class="track"></span><span class="knob"></span></label>
            <button class="btn sm" on:click={() => openEdit(r)} disabled={busy}>Edit</button>
            <button class="btn icon-only ghost" on:click={() => (removeTarget = r)} disabled={busy} title="Remove" aria-label="Remove {r.name || 'port forward'}">✕</button>
          {/if}
        </div>
      {/each}
      {#if !rules.length}
        <p class="hint" style="padding:16px;text-align:center">Nothing is open yet. Press “Open access” to let a device be reached from the internet.</p>
      {/if}
    </div>
  </div>
  <details class="adv" style="max-width:860px"><summary>Advanced details</summary><div class="advb">Each entry is a <span class="mono">config redirect</span> (DNAT) in <span class="mono">/etc/config/firewall</span> mapping <span class="mono">src_dport</span> to <span class="mono">dest_ip:dest_port</span>.</div></details>
  <LuciMap maxWidth="860px" rows={[
    { what: 'Add, edit, toggle, or remove port forwards & NAT loopback', luci: 'Network → Firewall → Port Forwards', config: '/etc/config/firewall' }
  ]} />
{/if}

<Modal
  open={reviewOpen}
  title={editId ? 'Review port forward change' : 'Open access from the internet?'}
  confirmLabel={editId ? 'Apply with rollback timer' : 'Open access'}
  danger={true}
  {busy}
  onConfirm={async () => { await commitSave(); }}
  onCancel={() => { reviewOpen = false; }}
>
  <ul class="mono" aria-label="Changes to apply" style="margin:0 0 10px;padding-left:18px;display:grid;gap:4px;font-size:12.5px;line-height:1.45">
    {#each reviewLines as l}<li>{l}</li>{/each}
  </ul>
  <p class="hint" style="margin:0">Applied with a 90-second rollback timer: if you can't confirm, the router restores the previous firewall.</p>
</Modal>

<Modal
  open={!!removeTarget}
  title="Remove “{removeTarget?.name || 'port forward'}”?"
  message={removeTarget ? `Devices on the internet will no longer reach ${describePortForward(removeTarget, wanIp, deviceName(removeTarget.destIp)).replace(/, reachable.*$/, '')}.` : ''}
  confirmLabel="Remove"
  danger={true}
  {busy}
  onConfirm={() => { if (removeTarget) void remove(removeTarget); }}
  onCancel={() => { removeTarget = null; }}
/>
