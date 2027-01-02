<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Notice from '../components/Notice.svelte';
  import { loadUsb, setSmb, setDlna, ejectMount, shareablePath, type UsbState } from '../lib/usb';
  import { toast } from '../lib/toast';
  import { t } from '../lib/i18n';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let data = $state<UsbState | null>(null);
  let smbOrig = '';
  let dlnaOrig = '';
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  async function load() {
    loading = true;
    try {
      data = await loadUsb();
      smbOrig = data ? JSON.stringify(data.smb) : '';
      dlnaOrig = data ? JSON.stringify(data.dlna) : '';
      error = '';
    }
    catch { error = tr('usbApps.couldNotReadTheStorage', 'Could not read the storage configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  let defPath = $derived(data?.mounts[0]?.mountpoint ?? '');
  const NEED_DRIVE = 'Choose a folder on an attached drive first';
  const matchedMount = (path: string, mounts: { mountpoint: string }[]) =>
    mounts.find((m) => path === m.mountpoint || path.startsWith(m.mountpoint + '/'))?.mountpoint ?? '';

  async function applySmb(): Promise<boolean> {
    if (!data) return false;
    const path = data.smb.path || defPath;
    if (data.smb.enabled && !shareablePath(path, data.mounts)) { toast(NEED_DRIVE, 'error'); return false; }
    busy = true;
    try { await setSmb(data.smb.enabled, path, data.smb.id, data.smb.server, Boolean(data.smb.writable)); toast(data.smb.enabled ? 'File sharing on' : 'File sharing off'); await load(); return true; }
    catch (e) { toast(errorText(e, tr('usbApps.couldNotUpdateFileSharing', 'Could not update file sharing')), 'error'); return false; }
    finally { busy = false; }
  }
  async function applyDlna(): Promise<boolean> {
    if (!data) return false;
    const path = data.dlna.path || defPath;
    if (data.dlna.enabled && !shareablePath(path, data.mounts)) { toast(NEED_DRIVE, 'error'); return false; }
    busy = true;
    try { await setDlna(data.dlna.enabled, path, data.dlna.id); toast(data.dlna.enabled ? 'Media server on' : 'Media server off'); await load(); return true; }
    catch (e) { toast(errorText(e, tr('usbApps.couldNotUpdateMediaServer', 'Could not update media server')), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'USB Storage settings',
    isDirty: () => {
      if ($session.readOnly || !data) return false;
      const sDirty = Boolean(data.smb.installed && smbOrig && JSON.stringify(data.smb) !== smbOrig);
      const dDirty = Boolean(data.dlna.installed && dlnaOrig && JSON.stringify(data.dlna) !== dlnaOrig);
      return sDirty || dDirty;
    },
    save: async () => {
      if (!data) return false;
      if (data.smb.installed && smbOrig && JSON.stringify(data.smb) !== smbOrig && !(await applySmb())) return false;
      if (data.dlna.installed && dlnaOrig && JSON.stringify(data.dlna) !== dlnaOrig && !(await applyDlna())) return false;
      return true;
    },
    discard: () => {
      if (!data) return;
      if (smbOrig) data.smb = JSON.parse(smbOrig);
      if (dlnaOrig) data.dlna = JSON.parse(dlnaOrig);
    }
  }));
  async function doEject(mnt: string) {
    busy = true;
    try { await ejectMount(mnt); toast(tr('usbApps.safelyEjected', 'Safely ejected {mnt}', { mnt })); await load(); }
    catch (e) { toast(errorText(e, tr('usbApps.couldNotEjectDrive', 'Could not eject drive')), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('usbApps.shareAUsbDriveWith', 'Share a USB drive with your devices and stream media from it.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-grid u-gap-12"><div class="skel u-h-80"></div></div></div>
{:else if error || !data}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel u-max-w-720 u-mb-16">
    <div class="panel-h"><h2>{tr('usbApps.attachedStorage', 'Attached storage')}</h2><span class="statechip {data.mounts.length ? 'st-ok' : 'st-sched'}">{tr('usbApps.mounted2', '{count} mounted', { count: data.mounts.length })}</span></div>
    <div class="panel-b">
      {#if data.mounts.length}
        {#each data.mounts as m, ki (ki)}
          <div class="devrow2 u-cursor-default">
            <span class="ic"><Icon name="i-usb" size={18} /></span>
            <span class="dn"><b class="mono">{m.mountpoint}</b><small class="mono">{m.device} · {m.fstype}</small></span>
            <span class="statechip st-ok">{tr('usbApps.mounted', 'Mounted')}</span>
            {#if !$session.readOnly && /^\/(mnt|media)\/[a-zA-Z0-9._-]+$/.test(m.mountpoint)}
              <button class="btn sm" onclick={() => doEject(m.mountpoint)} disabled={busy}>{tr('usbApps.safeEject', 'Safe Eject')}</button>
            {/if}
          </div>
        {/each}
      {:else}
        <p class="hint u-m-0">{tr('usbApps.noUsbStorageDetectedPlug', 'No USB storage detected. Plug in a drive (and install')} <span class="mono">{tr('usbApps.blockMount', 'block-mount')}</span> + <span class="mono">{tr('usbApps.kmodFsExt4', 'kmod-fs-ext4')}</span> {tr('usbApps.ifNeeded', 'if needed).')}</p>
      {/if}
    </div>
  </div>

  <div class="panel u-max-w-720 u-mb-16">
    <div class="panel-h">
      <h2>{tr('usbApps.networkFileSharingSmb', 'Network file sharing (SMB)')}</h2>
      {#if data.smb.installed}<span class="statechip {data.smb.enabled ? 'st-ok' : 'st-sched'}">{data.smb.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !data.smb.installed}
        <p class="hint u-m-0">{tr('common.install', 'Install')} <span class="mono">{tr('usbApps.ksmbdServer', 'ksmbd-server')}</span> {tr('usbApps.or', '(or')} <span class="mono">{tr('usbApps.samba4', 'samba4')}</span>{tr('usbApps.toShareFilesWithWindows', ') to share files with Windows, macOS and phones.')}</p>
      {:else}
        {#if data.smb.enabled && data.smb.path && !shareablePath(data.smb.path, data.mounts)}
          <Notice class="u-mb-12" role="alert">
            <b>{tr('usbApps.driveNotAttached', 'Drive not attached:')}</b>
            {tr('usbApps.driveNotAttachedWhy', 'the shared folder is not mounted right now. Plug the drive back in or turn sharing off.')}
          </Notice>
        {/if}
        <div class="form-row"><div class="lbl">{tr('usbApps.shareOverTheNetwork', 'Share over the network')}<Help text={tr('usbApps.makesTheFolderBelowReachable', 'Makes the folder below reachable at \\\\\\\\router (SMB).')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={data.smb.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">{tr('usbApps.folder', 'Folder')}<Help text={tr('usbApps.folderOnAnAttachedDrive', 'Folder on an attached drive. Defaults to the first mounted drive.')} /></div>
          <div class="ctl u-flex-wrap u-gap-8">
            {#if data.mounts.length}
              <select
                value={matchedMount(data.smb.path, data.mounts)}
                onchange={(e) => { if (data && e.currentTarget.value) data.smb.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label={tr('usbApps.mountedDriveForSmb', 'Mounted drive for SMB')}
              >
                <option value="">{tr('usbApps.chooseDrive', 'Choose drive…')}</option>
                {#each data.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={data.smb.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" class="u-w-min-260-100p u-min-w-0" disabled={$session.readOnly} />
          </div></div>
                <div class="form-row"><div class="lbl">{t('usb.smbWrite', {}, 'Allow changes from the network')}<Help text={t('usb.smbWriteHelp', {}, 'The share has no password. When this is on, any device on your network (including guests) can add, change or delete files on the drive. Leave it off for read-only sharing.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" checked={Boolean(data.smb.writable)} onchange={(e) => { if (data) data.smb.writable = e.currentTarget.checked; }} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if data.smb.writable}<p class="hint u-m-0-0-8 u-c-var-warn-inherit">{t('usb.smbWriteWarn', {}, 'Anyone on your network can change or delete these files, with no password.')}</p>{/if}
{#if !$session.readOnly}<div class="form-actions"><button class="btn primary" onclick={applySmb} disabled={busy}>{tr('common.apply', 'Apply')}</button></div>{/if}
      {/if}
    </div>
  </div>

  <div class="panel u-max-w-720">
    <div class="panel-h">
      <h2>{tr('usbApps.mediaServerDlna', 'Media server (DLNA)')}</h2>
      {#if data.dlna.installed}<span class="statechip {data.dlna.enabled ? 'st-ok' : 'st-sched'}">{data.dlna.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>{/if}
    </div>
    <div class="panel-b">
      {#if !data.dlna.installed}
        <p class="hint u-m-0">{tr('common.install', 'Install')} <span class="mono">{tr('usbApps.minidlna', 'minidlna')}</span> {tr('usbApps.toStreamMediaToTvs', 'to stream media to TVs and players.')}</p>
      {:else}
        {#if data.dlna.enabled && data.dlna.path && !shareablePath(data.dlna.path, data.mounts)}
          <Notice class="u-mb-12" role="alert">
            <b>{tr('usbApps.driveNotAttached', 'Drive not attached:')}</b>
            {tr('usbApps.mediaDriveNotAttachedWhy', 'the media folder is not mounted right now. Plug the drive back in or turn the media server off.')}
          </Notice>
        {/if}
        <div class="form-row"><div class="lbl">{tr('usbApps.streamMedia', 'Stream media')}</div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={data.dlna.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">{tr('usbApps.mediaFolder', 'Media folder')}</div>
          <div class="ctl u-flex-wrap u-gap-8">
            {#if data.mounts.length}
              <select
                value={matchedMount(data.dlna.path, data.mounts)}
                onchange={(e) => { if (data && e.currentTarget.value) data.dlna.path = e.currentTarget.value; }}
                disabled={$session.readOnly}
                aria-label={tr('usbApps.mountedDriveForDlna', 'Mounted drive for DLNA')}
              >
                <option value="">{tr('usbApps.chooseDrive', 'Choose drive…')}</option>
                {#each data.mounts as m, ki (ki)}<option value={m.mountpoint}>{m.mountpoint} ({m.fstype})</option>{/each}
              </select>
            {/if}
            <input type="text" bind:value={data.dlna.path} placeholder={defPath || "/mnt/usb"} spellcheck="false" class="u-w-min-260-100p u-min-w-0" disabled={$session.readOnly} />
          </div></div>
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" onclick={applyDlna} disabled={busy}>{tr('common.apply', 'Apply')}</button></div>{/if}
      {/if}
    </div>
  </div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'Attached storage mounts & safe eject', luci: 'System → Mount Points', config: '/etc/config/fstab' },
    { what: 'Network file sharing (SMB / Samba)', luci: 'Services → Network Shares', config: '/etc/config/ksmbd · /etc/config/samba4' },
    { what: 'Media server (DLNA / miniDLNA)', luci: 'Services → miniDLNA', config: '/etc/config/minidlna' }
  ]} />
{/if}
