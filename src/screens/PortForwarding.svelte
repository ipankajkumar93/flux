<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadPortForwards, addPortForward, savePortForward, deletePortForward, type PortFwd
  } from '../lib/firewall';
  import { getWan, getClients, type Client } from '../lib/net';
  import { startRollbackConfirm } from '../lib/confirm';
  import { defaultUbusClient } from '../lib/ubus';
  import { isCidr4, isIpv4, isPortOrRange } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let rules: PortFwd[] = [];
  let wanIp = '';
  let clients: Client[] = [];
  let loading = true;
  let error = '';
  let busy = false;
  let formOpen = false;
  let editId: string | null = null;
  let pfReviewOpen = false;
  let pfReviewDiffs: { label: string; before: string; after: string }[] = [];
  let pfPendingPayload: Omit<PortFwd, 'id' | 'enabled'> | null = null;
  let removeTarget: PortFwd | null = null;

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
    pickPreset(PRESETS[0]!); // PRESETS is a fixed non-empty table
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

  async function executeSave(payload: Omit<PortFwd, 'id' | 'enabled'>): Promise<boolean> {
    busy = true;
    try {
      if (editId) {
        const cur = rules.find((x) => x.id === editId);
        await savePortForward({ ...payload, id: editId, enabled: cur?.enabled ?? true }, defaultUbusClient, true);
        toast('Port forward updated — confirm to keep');
      } else {
        await addPortForward(payload, defaultUbusClient, true);
        toast('Opened access to ' + deviceName(payload.destIp) + ' — confirm to keep');
      }
      pfReviewOpen = false;
      pfPendingPayload = null;
      formOpen = false; editId = null; formOrig = '';
      startRollbackConfirm('Port Forwarding rules', {
        timeout: 90,
        configs: ['firewall'],
        onKeep: load,
        onRevert: load
      });
      await load();
      return true;
    } catch (e) { toast(failText('Could not save port forward', e), 'error'); return false; }
    finally { busy = false; }
  }

  async function save(skipReview = false): Promise<boolean> {
    if (!destIp) { toast('Choose a device', 'error'); return false; }
    if (!isPortOrRange(port)) { toast('Enter a valid external port (1–65535 or a-b)', 'error'); return false; }
    if (destPort.trim() && !isPortOrRange(destPort)) { toast('Enter a valid internal port', 'error'); return false; }
    if (!isIpv4(destIp)) { toast('Device address must be a valid IPv4 address', 'error'); return false; }
    if (srcIp.trim() && !isIpv4(srcIp.trim()) && !isCidr4(srcIp.trim())) { toast('Source must be an IPv4 address or network such as 203.0.113.0/24', 'error'); return false; }

    // A preset's label only describes its own ports: if the ports or protocol were changed but the
    // name was left as the preset label, don't save "Minecraft" for e.g. 18443 -> 443.
    const pre = PRESETS.find((x) => x.id === preset);
    const presetEdited = !!pre && pre.id !== 'custom' && name.trim() === pre.label &&
      (port.trim() !== pre.port || (destPort.trim() || port.trim()) !== pre.port || proto !== pre.proto);
    const payload = {
      name: presetEdited ? `Port ${port.trim()}` : (name.trim() || 'Service'),
      proto,
      port: port.trim(),
      destPort: destPort.trim() || port.trim(),
      destIp: destIp.trim(),
      srcIp: srcIp.trim(),
      reflection
    };
    if (skipReview) {
      return executeSave(payload);
    }

    const prev = editId ? rules.find((x) => x.id === editId) : null;
    const diffs: { label: string; before: string; after: string }[] = [];
    const fmtPorts = (ext: string, intr: string) => (intr && intr !== ext ? `${ext} → ${intr}` : ext);
    if (!prev) {
      diffs.push(
        { label: 'Rule name', before: 'New rule', after: payload.name },
        { label: 'Target device', before: '—', after: `${deviceName(payload.destIp)} (${payload.destIp})` },
        { label: 'Ports', before: '—', after: `${fmtPorts(payload.port, payload.destPort)} (${protoLabel(payload.proto)})` }
      );
      if (payload.srcIp) diffs.push({ label: 'Allowed source', before: '—', after: payload.srcIp });
      if (payload.reflection) diffs.push({ label: 'NAT loopback', before: '—', after: 'Enabled' });
    } else {
      if (prev.name !== payload.name) diffs.push({ label: 'Rule name', before: prev.name, after: payload.name });
      if (prev.destIp !== payload.destIp) diffs.push({ label: 'Target device', before: prev.destIp, after: payload.destIp });
      const prevP = `${fmtPorts(prev.port, prev.destPort)} (${protoLabel(prev.proto)})`;
      const nextP = `${fmtPorts(payload.port, payload.destPort)} (${protoLabel(payload.proto)})`;
      if (prevP !== nextP) diffs.push({ label: 'Ports', before: prevP, after: nextP });
      if ((prev.srcIp || '') !== payload.srcIp) diffs.push({ label: 'Allowed source', before: prev.srcIp || 'Anyone', after: payload.srcIp || 'Anyone' });
      if (prev.reflection !== payload.reflection) diffs.push({ label: 'NAT loopback', before: prev.reflection ? 'On' : 'Off', after: payload.reflection ? 'On' : 'Off' });
    }
    pfPendingPayload = payload;
    pfReviewDiffs = diffs.length ? diffs : [{ label: 'Rule', before: prev?.name || '—', after: payload.name }];
    pfReviewOpen = true;
    return false;
  }
  onDestroy(registerUnsavedGuard({
    label: 'Port Forwarding rule',
    isDirty: () => !$session.readOnly && formOpen && Boolean(formOrig && formSnap() !== formOrig),
    save: () => save(true),
    discard: () => { formOpen = false; editId = null; formOrig = ''; }
  }));

  async function toggle(r: PortFwd) {
    busy = true;
    const want = !r.enabled;
    try {
      r.enabled = want;
      await savePortForward(r, defaultUbusClient, true);
      rules = rules;
      toast(want ? 'Access opened — confirm to keep' : 'Access paused — confirm to keep');
      startRollbackConfirm('Port Forwarding rules', {
        timeout: 90,
        configs: ['firewall'],
        onKeep: load,
        onRevert: load
      });
    } catch (e) { r.enabled = !want; rules = rules; toast(failText('Could not change access', e), 'error'); }
    finally { busy = false; }
  }
  async function confirmRemove() {
    if (!removeTarget) return;
    const tgt = removeTarget;
    busy = true;
    try {
      await deletePortForward(tgt.id, defaultUbusClient, true);
      removeTarget = null;
      toast('Access removed — confirm to keep', 'info');
      startRollbackConfirm('Remove Port Forward rule', {
        timeout: 90,
        configs: ['firewall'],
        onKeep: load,
        onRevert: load
      });
      await load();
    } catch (e) { toast(failText('Could not remove', e), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Let people on the internet reach a game server, camera, or app in your home.</p></div>
  {#if !$session.readOnly}
    <button class="btn primary" on:click={() => (formOpen ? (formOpen = false) : openNew())}>+ Open access</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:10px"><div class="skel" style="height:46px"></div><div class="skel" style="height:46px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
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
        <div class="form-row"><div class="lbl">Rule name</div><div class="ctl"><input type="text" aria-label="Rule name" bind:value={name} style="width:min(280px,100%);min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div></div>
        <div class="form-row"><div class="lbl">Target device<Help text="The local device receiving incoming connections." /></div>
          <div class="ctl"><select aria-label="Target device" bind:value={destIp}><option value="">Choose a device…</option>{#each clients as c}<option value={c.ip}>{c.name} ({c.ip})</option>{/each}</select>
            <span class="hint">or</span><input type="text" class="mono" aria-label="Target device IP" bind:value={destIp} placeholder="192.168.1.x" style="width:min(180px,100%);min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div>
        </div>
        <div class="form-row"><div class="lbl">External → Internal port<Help text="External port is what the internet connects to; internal port is what the device listens on (usually the same)." /></div>
          <div class="ctl">
            <input type="text" class="mono" aria-label="External port" bind:value={port} placeholder="External (e.g. 443)" style="flex:0 1 110px;min-width:84px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
            <span class="hint">→</span>
            <input type="text" class="mono" aria-label="Internal port" bind:value={destPort} placeholder="Internal" style="flex:0 1 110px;min-width:84px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
            <select aria-label="Protocol" bind:value={proto}><option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp udp">TCP/UDP</option></select>
          </div>
        </div>
        <details class="adv" style="margin-top:4px">
          <summary>Advanced options</summary>
          <div class="advb">
            <div class="form-row"><div class="lbl">Allow only from IP<Help text="Optional: restrict access so only a specific remote IP can connect." /></div><div class="ctl"><input type="text" aria-label="Allow only from IP" class="mono" bind:value={srcIp} placeholder="Anyone (optional)" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} /></div></div>
            <div class="form-row" style="border:0"><div class="lbl">NAT Loopback (Reflection)<Help text="Lets devices inside your home reach your public IP/domain using this forward." /></div>
              <div class="ctl"><label class="toggle"><input type="checkbox" aria-label="NAT loopback" bind:checked={reflection} /><span class="track"></span><span class="knob"></span></label></div></div>
          </div>
        </details>
        <div class="form-actions"><button class="btn" on:click={() => (formOpen = false)}>Cancel</button><button class="btn primary" on:click={() => save(false)} disabled={busy}>{editId ? 'Save changes' : 'Open access'}</button></div>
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
            <button class="btn icon-only ghost" on:click={() => (removeTarget = r)} disabled={busy} title="Delete" aria-label="Delete {r.name || deviceName(r.destIp)}">✕</button>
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
  open={pfReviewOpen}
  title={editId ? 'Review port forward changes' : 'Review new port forward'}
  confirmLabel="Apply with rollback timer"
  {busy}
  onConfirm={async () => { if (pfPendingPayload) await executeSave(pfPendingPayload); }}
  onCancel={() => { pfReviewOpen = false; pfPendingPayload = null; }}
>
  <div class="ro-box" style="width:100%;margin-bottom:10px">
    {#each pfReviewDiffs as d}
      <div class="ro-row">
        <span class="ro-tag">{d.label}</span>
        <span class="ro-val mono">{d.before} → {d.after}</span>
      </div>
    {/each}
  </div>
  <p class="hint" style="margin:0">Applied with a 90-second auto-rollback timer so firewall mistakes revert safely.</p>
</Modal>

<Modal
  open={!!removeTarget}
  title="Delete port forward?"
  message={removeTarget ? `Delete "${removeTarget.name || deviceName(removeTarget.destIp)}" (${removeTarget.port} → ${removeTarget.destIp})?` : ''}
  confirmLabel="Delete rule"
  danger={true}
  {busy}
  onConfirm={confirmRemove}
  onCancel={() => { removeTarget = null; }}
/>
