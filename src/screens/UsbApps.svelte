<script lang="ts">
  import { errorText } from '../lib/errors';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadUsb, setSmb, setDlna, ejectMount, shareablePath, type UsbState } from '../lib/usb';
  import { toast } from '../lib/toast';
  import { t } from '../lib/i18n';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let state: UsbState | null = null;
  let smbOrig = '';
  let dlnaOrig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try {
      state = await loadUsb();
      smbOrig = state ? JSON.stringify(state.smb) : '';
      dlnaOrig = state ? JSON.stringify(state.dlna) : '';
      error = '';
    }
    catch { error = 'Could not read the storage configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  $: defPath = state?.mounts[0]?.mountpoint ?? '';
  const NEED_DRIVE = 'Choose a folder on an attached drive first';
  const matchedMount = (path: string, mounts: { mountpoint: string }[]) =>
    mounts.find((m) => path === m.mountpoint || path.startsWith(m.mountpoint + '/'))?.mountpoint ?? '';

  async function applySmb(): Promise<boolean> {
    if (!state) return false;
    const path = state.smb.path || defPath;
    if (state.smb.enabled && !shareablePath(path, state.mounts)) { toast(NEED_DRIVE, 'error'); return false; }
    busy = true;
    try { await setSmb(state.smb.enabled, path, state.smb.id, state.smb.server, Boolean(state.smb.writable)); toast(state.smb.enabled ? 'File sharing on' : 'File sharing off'); await load(); return true; }
    catch { toast('Could not update file sharing', 'error'); return false; }
    finally { busy = false; }
  }
  async function applyDlna(): Promise<boolean> {
    if (!state) return false;
    const path = state.dlna.path || defPath;
    if (state.dlna.enabled && !shareablePath(path, state.mounts)) { toast(NEED_DRIVE, 'error'); return false; }
    busy = true;
    try { await setDlna(state.dlna.enabled, path, state.dlna.id); toast(state.dlna.enabled ? 'Media server on' : 'Media server off'); await load(); return true; }
    catch { toast('Could not update media server', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'USB Storage settings',
    isDirty: () => {
      if ($session.readOnly || !state) return false;
      const sDirty = Boolean(state.smb.installed && smbOrig && JSON.stringify(state.smb) !== smbOrig);
      const dDirty = Boolean(state.dlna.installed && dlnaOrig && JSON.stringify(state.dlna) !== dlnaOrig);
      return sDirty || dDirty;
    },
    save: async () => {
      if (!state) return false;
      if (state.smb.installed && smbOrig && JSON.stringify(state.smb) !== smbOrig && !(await applySmb())) return false;
      if (state.dlna.installed && dlnaOrig && JSON.stringify(state.dlna) !== dlnaOrig && !(await applyDlna())) return false;
      return true;
    },
    discard: () => {
      if (!state) return;
      if (smbOrig) state.smb = JSON.parse(smbOrig);
      if (dlnaOrig) state.dlna = JSON.parse(dlnaOrig);
    }
  }));
  async function doEject(mnt: string) {
    busy = true;
    try { await ejectMount(mnt); toast(`Safely ejected ${mnt}`); await load(); }
    catch (e) { toast(errorText(e, 'Could not eject drive'), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Share a USB drive with your devices and stream media from it.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h"><h2>Attached storage</h2><span class="statechip {state.mounts.length ? 'st-ok' : 'st-sched'}">{state.mounts.length} mounted</span></div>
    <div class="panel-b">
      {#if state.mounts.length}
        {#each state.mounts as m, ki (ki)}
          <div class="devrow2" style="cursor:default">
            <span class="ic"><Icon name="i-services" size={18} /></span>
            <span class="dn"><b class="mono">{m.mountpoint}</b><small class="mono">{m.device} · {m.fstype}</small></span>
            <span class="statechip st-ok">Mounted</span>
            {#if !$session.readOnly && /^\/(mnt|media)\/[a-zA-Z0-9._-]+$/.test(m.mountpoint)}
              <button class="btn sm" on:click={() => doEject(m.mountpoint)} disabled={busy}>Safe Eject</button>
            {/if}
          </div>
        {/each}
      {:else}
        <p class="hint" style="margin:0">No USB storage detected. Plug in a drive (and install <span class="mono">block-mount</span> + <span class="mono">kmod-fs-ext4</span> if needed).</p>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Network file sharing (SMB)</h2>
      {#if state.smb.installed}<span class="statechip {state.smb.enabled ? 'st-ok' : 'st-sched'}">{state.smb.enabled ? 'Active' : 'Off'}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !state.smb.installed}
        <p class="hint" style="margin:0">Install <span class="mono">ksmbd-server</span> (or <span class="mono">samba4</span>) to share files with Windows, macOS and phones.</p>
      {:else}
        <div class="form-row"><div class="lbl">Share over the network<Help text="Makes the folder below reachable at \\\\router (SMB)." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.smb.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">Folder<Help text="Folder on an attached drive. Defaults to the first mounted drive." /></div>
          <div class="ctl" style="flex-wrap:wrap;gap:8px">
            {#if state.mounts.length}
              <select
                value={matchedMount(state.smb.path, state.mounts)}
                on:change={(e) => { if (state && e.currentTarget.value) state.smb.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label="Mounted drive for SMB"
              >
                <option value="">Choose drive…</option>
                {#each state.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={state.smb.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" style="width:min(260px,100%);min-width:0" disabled={$session.readOnly} />
          </div></div>
                <div class="form-row"><div class="lbl">{t('usb.smbWrite', {}, 'Allow changes from the network')}<Help text={t('usb.smbWriteHelp', {}, 'The share has no password. When this is on, any device on your network (including guests) can add, change or delete files on the drive. Leave it off for read-only sharing.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" checked={Boolean(state.smb.writable)} on:change={(e) => { if (state) state.smb.writable = e.currentTarget.checked; }} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if state.smb.writable}<p class="hint" style="margin:0 0 8px;color:var(--warn, inherit)">{t('usb.smbWriteWarn', {}, 'Anyone on your network can change or delete these files, with no password.')}</p>{/if}
{#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applySmb} disabled={busy}>Apply</button></div>{/if}
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>Media server (DLNA)</h2>
      {#if state.dlna.installed}<span class="statechip {state.dlna.enabled ? 'st-ok' : 'st-sched'}">{state.dlna.enabled ? 'Active' : 'Off'}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !state.dlna.installed}
        <p class="hint" style="margin:0">Install <span class="mono">minidlna</span> to stream media to TVs and players.</p>
      {:else}
        <div class="form-row"><div class="lbl">Stream media</div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.dlna.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">Media folder</div>
          <div class="ctl" style="flex-wrap:wrap;gap:8px">
            {#if state.mounts.length}
              <select
                value={matchedMount(state.dlna.path, state.mounts)}
                on:change={(e) => { if (state && e.currentTarget.value) state.dlna.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label="Mounted drive for DLNA"
              >
                <option value="">Choose drive…</option>
                {#each state.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={state.dlna.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" style="width:min(260px,100%);min-width:0" disabled={$session.readOnly} />
          </div></div>
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applyDlna} disabled={busy}>Apply</button></div>{/if}
      {/if}
    </div>
  </div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'Attached storage mounts & safe eject', luci: 'System → Mount Points', config: '/etc/config/fstab' },
    { what: 'Network file sharing (SMB / Samba)', luci: 'Services → Network Shares', config: '/etc/config/ksmbd · /etc/config/samba4' },
    { what: 'Media server (DLNA / miniDLNA)', luci: 'Services → miniDLNA', config: '/etc/config/minidlna' }
  ]} />
{/if}
