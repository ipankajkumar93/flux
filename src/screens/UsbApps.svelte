<script lang="ts">
  import { tr } from '../lib/i18n';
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
    catch { error = tr('usbApps.couldNotReadTheStorage', 'Could not read the storage configuration.'); }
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
    catch (e) { toast(errorText(e, tr('usbApps.couldNotUpdateFileSharing', 'Could not update file sharing')), 'error'); return false; }
    finally { busy = false; }
  }
  async function applyDlna(): Promise<boolean> {
    if (!state) return false;
    const path = state.dlna.path || defPath;
    if (state.dlna.enabled && !shareablePath(path, state.mounts)) { toast(NEED_DRIVE, 'error'); return false; }
    busy = true;
    try { await setDlna(state.dlna.enabled, path, state.dlna.id); toast(state.dlna.enabled ? 'Media server on' : 'Media server off'); await load(); return true; }
    catch (e) { toast(errorText(e, tr('usbApps.couldNotUpdateMediaServer', 'Could not update media server')), 'error'); return false; }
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
    try { await ejectMount(mnt); toast(tr('usbApps.safelyEjected', 'Safely ejected {mnt}', { mnt })); await load(); }
    catch (e) { toast(errorText(e, tr('usbApps.couldNotEjectDrive', 'Could not eject drive')), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('usbApps.shareAUsbDriveWith', 'Share a USB drive with your devices and stream media from it.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h"><h2>{tr('usbApps.attachedStorage', 'Attached storage')}</h2><span class="statechip {state.mounts.length ? 'st-ok' : 'st-sched'}">{tr('usbApps.mounted2', '{count} mounted', { count: state.mounts.length })}</span></div>
    <div class="panel-b">
      {#if state.mounts.length}
        {#each state.mounts as m, ki (ki)}
          <div class="devrow2" style="cursor:default">
            <span class="ic"><Icon name="i-services" size={18} /></span>
            <span class="dn"><b class="mono">{m.mountpoint}</b><small class="mono">{m.device} · {m.fstype}</small></span>
            <span class="statechip st-ok">{tr('usbApps.mounted', 'Mounted')}</span>
            {#if !$session.readOnly && /^\/(mnt|media)\/[a-zA-Z0-9._-]+$/.test(m.mountpoint)}
              <button class="btn sm" on:click={() => doEject(m.mountpoint)} disabled={busy}>{tr('usbApps.safeEject', 'Safe Eject')}</button>
            {/if}
          </div>
        {/each}
      {:else}
        <p class="hint" style="margin:0">{tr('usbApps.noUsbStorageDetectedPlug', 'No USB storage detected. Plug in a drive (and install')} <span class="mono">{tr('usbApps.blockMount', 'block-mount')}</span> + <span class="mono">{tr('usbApps.kmodFsExt4', 'kmod-fs-ext4')}</span> {tr('usbApps.ifNeeded', 'if needed).')}</p>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('usbApps.networkFileSharingSmb', 'Network file sharing (SMB)')}</h2>
      {#if state.smb.installed}<span class="statechip {state.smb.enabled ? 'st-ok' : 'st-sched'}">{state.smb.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !state.smb.installed}
        <p class="hint" style="margin:0">{tr('common.install', 'Install')} <span class="mono">{tr('usbApps.ksmbdServer', 'ksmbd-server')}</span> {tr('usbApps.or', '(or')} <span class="mono">{tr('usbApps.samba4', 'samba4')}</span>{tr('usbApps.toShareFilesWithWindows', ') to share files with Windows, macOS and phones.')}</p>
      {:else}
        <div class="form-row"><div class="lbl">{tr('usbApps.shareOverTheNetwork', 'Share over the network')}<Help text={tr('usbApps.makesTheFolderBelowReachable', 'Makes the folder below reachable at \\\\\\\\router (SMB).')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.smb.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">{tr('usbApps.folder', 'Folder')}<Help text={tr('usbApps.folderOnAnAttachedDrive', 'Folder on an attached drive. Defaults to the first mounted drive.')} /></div>
          <div class="ctl" style="flex-wrap:wrap;gap:8px">
            {#if state.mounts.length}
              <select
                value={matchedMount(state.smb.path, state.mounts)}
                on:change={(e) => { if (state && e.currentTarget.value) state.smb.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label={tr('usbApps.mountedDriveForSmb', 'Mounted drive for SMB')}
              >
                <option value="">{tr('usbApps.chooseDrive', 'Choose drive…')}</option>
                {#each state.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={state.smb.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" style="width:min(260px,100%);min-width:0" disabled={$session.readOnly} />
          </div></div>
                <div class="form-row"><div class="lbl">{t('usb.smbWrite', {}, 'Allow changes from the network')}<Help text={t('usb.smbWriteHelp', {}, 'The share has no password. When this is on, any device on your network (including guests) can add, change or delete files on the drive. Leave it off for read-only sharing.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" checked={Boolean(state.smb.writable)} on:change={(e) => { if (state) state.smb.writable = e.currentTarget.checked; }} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if state.smb.writable}<p class="hint" style="margin:0 0 8px;color:var(--warn, inherit)">{t('usb.smbWriteWarn', {}, 'Anyone on your network can change or delete these files, with no password.')}</p>{/if}
{#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applySmb} disabled={busy}>{tr('common.apply', 'Apply')}</button></div>{/if}
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>{tr('usbApps.mediaServerDlna', 'Media server (DLNA)')}</h2>
      {#if state.dlna.installed}<span class="statechip {state.dlna.enabled ? 'st-ok' : 'st-sched'}">{state.dlna.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !state.dlna.installed}
        <p class="hint" style="margin:0">{tr('common.install', 'Install')} <span class="mono">{tr('usbApps.minidlna', 'minidlna')}</span> {tr('usbApps.toStreamMediaToTvs', 'to stream media to TVs and players.')}</p>
      {:else}
        <div class="form-row"><div class="lbl">{tr('usbApps.streamMedia', 'Stream media')}</div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.dlna.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">{tr('usbApps.mediaFolder', 'Media folder')}</div>
          <div class="ctl" style="flex-wrap:wrap;gap:8px">
            {#if state.mounts.length}
              <select
                value={matchedMount(state.dlna.path, state.mounts)}
                on:change={(e) => { if (state && e.currentTarget.value) state.dlna.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label={tr('usbApps.mountedDriveForDlna', 'Mounted drive for DLNA')}
              >
                <option value="">{tr('usbApps.chooseDrive', 'Choose drive…')}</option>
                {#each state.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={state.dlna.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" style="width:min(260px,100%);min-width:0" disabled={$session.readOnly} />
          </div></div>
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applyDlna} disabled={busy}>{tr('common.apply', 'Apply')}</button></div>{/if}
      {/if}
    </div>
  </div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'Attached storage mounts & safe eject', luci: 'System → Mount Points', config: '/etc/config/fstab' },
    { what: 'Network file sharing (SMB / Samba)', luci: 'Services → Network Shares', config: '/etc/config/ksmbd · /etc/config/samba4' },
    { what: 'Media server (DLNA / miniDLNA)', luci: 'Services → miniDLNA', config: '/etc/config/minidlna' }
  ]} />
{/if}
