<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    firmwareInfo, uploadFirmware, testFirmware, flashFirmware, cleanFirmware,
    downloadBackup, restoreBackup, loadKeepList, saveKeepList, factoryReset, checkOpenWrtRelease,
    type FwInfo
  } from '../lib/firmware';
  import { formatBytes } from '../lib/net';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { loadHealReport, type HealReport } from '../lib/snapshots';
  import SnapshotsPanel from '../components/firmware/SnapshotsPanel.svelte';

  let info: FwInfo | null = null;
  let keepList = '';
  let keepOrig = '';
  let loading = true;
  let error = '';

  let file: File | null = null;
  let stage: 'pick' | 'checking' | 'ready' | 'invalid' | 'flashing' = 'pick';
  let sizeStr = '';
  let validMsg = '';
  let keep = true;

  let asuInfo: { latest: string; url: string } | null = null;
  let asuChecking = false;

  let restoreFile: File | null = null;
  let resetOpen = false;
  let busy = false;
  let healReport: HealReport | null = null;
  let healDismissed = false;


  async function refreshHeal() {
    healReport = await loadHealReport().catch(() => null);
  }

  async function load() {
    loading = true;
    try {
      [info, keepList] = await Promise.all([firmwareInfo(), loadKeepList()]);
      keepOrig = keepList;
      error = '';
      void refreshHeal();
    } catch { error = tr('firmware.couldNotReadTheCurrent', 'Could not read the current firmware information.'); }
    finally { loading = false; }
  }
  onMount(load);

  function onFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0] ?? null;
    file = f;
    stage = 'pick'; validMsg = ''; sizeStr = f ? formatBytes(f.size) : '';
  }

  async function uploadAndCheck() {
    if (!file) return;
    stage = 'checking';
    try {
      const up = await uploadFirmware(file);
      sizeStr = formatBytes(up.size || file.size);
      const t = await testFirmware();
      if (t.code === 0) { stage = 'ready'; validMsg = 'Image looks valid for this device.'; }
      else {
        stage = 'invalid';
        validMsg = (t.stderr || t.stdout || 'The router rejected this image.').trim();
        await cleanFirmware(); // a refused image is of no use; do not leave it in the router's RAM (HW-48)
      }
    } catch (e) {
      stage = 'invalid';
      validMsg = errorText(e, '') === 'cgi-io missing'
        ? 'Upload endpoint missing — install the "cgi-io" package to flash from the browser.'
        : 'Upload failed. Check the file and try again.';
    }
  }

  async function doFlash() {
    if (stage !== 'ready') return;
    stage = 'flashing';
    try {
      await flashFirmware(keep);
      toast(tr('firmware.flashingStartedDoNotPower', 'Flashing started — do not power off.'));
    } catch {
      toast(tr('firmware.couldNotStartTheFlash', 'Could not start the flash'), 'error');
      stage = 'ready';
    }
  }
  async function cancel() {
    await cleanFirmware();
    file = null; stage = 'pick'; validMsg = ''; sizeStr = '';
  }

  let backupBusy = false;
  let restoreBusy = false;
  async function doBackup() {
    backupBusy = true;
    try { await downloadBackup(); toast(tr('firmware.backupDownloaded', 'Backup downloaded')); }
    catch (e) { toast(errorText(e, '') === 'cgi-io missing' ? 'Needs the "cgi-io" package' : 'Could not create the backup', 'error'); }
    finally { backupBusy = false; }
  }

  function pickRestore(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0] ?? null;
    (e.target as HTMLInputElement).value = '';
    if (f) restoreFile = f;
  }
  async function confirmRestore() {
    if (!restoreFile) return;
    const f = restoreFile;
    restoreFile = null;
    restoreBusy = true;
    try { await restoreBackup(f); toast(tr('firmware.restoringRouterRebooting', 'Restoring — router rebooting')); }
    catch (e) { toast(errorText(e, '') === 'cgi-io missing' ? 'Needs the "cgi-io" package' : 'Could not restore the backup', 'error'); }
    finally { restoreBusy = false; }
  }

  async function saveKeep(): Promise<boolean> {
    busy = true;
    try { await saveKeepList(keepList); keepOrig = keepList; toast(tr('firmware.backupKeepListSaved', 'Backup keep-list saved')); return true; }
    catch { toast(tr('firmware.couldNotSaveKeepList', 'Could not save keep-list'), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Backup keep-list',
    isDirty: () => !$session.readOnly && keepList !== keepOrig,
    save: saveKeep,
    discard: () => { keepList = keepOrig; }
  }));

  async function checkAsu() {
    asuChecking = true;
    asuInfo = await checkOpenWrtRelease();
    if (!asuInfo) toast(tr('firmware.couldNotReachOpenwrtFirmware', 'Could not reach OpenWrt firmware selector'), 'warning');
    asuChecking = false;
  }

  async function doFactoryReset() {
    busy = true;
    try { await factoryReset(); resetOpen = false; }
    catch (e) { toast(errorText(e, tr('firmware.couldNotTriggerFactoryReset', 'Could not trigger factory reset')), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('firmware.backUpSettingsUpgradeOpenwrt', 'Back up settings, upgrade OpenWrt firmware, or reset to factory defaults.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel" style="max-width:740px;margin-bottom:16px">
    <div class="panel-h"><h2>{tr('firmware.currentFirmware', 'Current Firmware')}</h2>
      <button class="btn sm" style="margin-left:auto" on:click={checkAsu} disabled={asuChecking}>{asuChecking ? tr('common.checking', 'Checking…') : tr('firmware.checkOpenwrtReleases', 'Check OpenWrt releases')}</button>
    </div>
    <div class="panel-b">
      <div class="ro-box" style="width:100%">
        <div class="ro-row"><span class="ro-tag">{tr('firmware.model', 'Model')}</span><span class="ro-val">{info?.model || '—'}</span></div>
        <div class="ro-row"><span class="ro-tag">{tr('common.firmware', 'Firmware')}</span><span class="ro-val mono">{info?.firmware || '—'}</span></div>
        {#if info?.target}<div class="ro-row"><span class="ro-tag">{tr('firmware.target', 'Target')}</span><span class="ro-val mono">{info.target}</span></div>{/if}
        {#if asuInfo}
          <div class="ro-row"><span class="ro-tag">{tr('firmware.latest', 'Latest')}</span><span class="ro-val"><a href={asuInfo.url} target="_blank" rel="noopener">{tr('firmware.firmwareSelector', '{latest} — Firmware Selector ›', { latest: asuInfo.latest })}</a></span></div>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="max-width:740px;margin-bottom:16px">
    <div class="panel-h"><h2>{tr('firmware.backupRestore', 'Backup & restore')}</h2></div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('firmware.backupSettings', 'Backup settings')}<Help text={tr('firmware.downloadsATarGzOf', 'Downloads a .tar.gz of your router configuration (/etc).')} /></div>
        <div class="ctl"><button class="btn" on:click={doBackup} disabled={backupBusy}>{backupBusy ? tr('firmware.preparing', 'Preparing…') : tr('firmware.downloadBackup', 'Download backup')}</button></div></div>
      {#if !$session.readOnly}
        <div class="form-row"><div class="lbl">{tr('firmware.restoreSettings', 'Restore settings')}<Help text={tr('firmware.uploadsABackupArchiveAnd', 'Uploads a backup archive and applies it, then reboots.')} /></div>
          <div class="ctl"><label class="btn" style="cursor:pointer">{restoreBusy ? tr('firmware.restoring', 'Restoring…') : tr('firmware.chooseBackup', 'Choose backup…')}<input type="file" aria-label={tr('firmware.backupFile', 'Backup file')} accept=".tar.gz,.tgz,.tar" on:change={pickRestore} disabled={restoreBusy} style="display:none" /></label></div></div>
        <details class="adv" style="margin-top:8px">
          <summary>{tr('firmware.filesPreservedAcrossBackupsUpgrades', 'Files preserved across backups & upgrades (/etc/sysupgrade.conf)')}</summary>
          <div class="advb">
            <textarea rows="4" aria-label={tr('firmware.extraFilesAndFoldersTo', 'Extra files and folders to keep')} bind:value={keepList} placeholder="/etc/custom/"></textarea>
            <div class="form-actions"><button class="btn sm primary" on:click={saveKeep} disabled={busy}>{tr('firmware.saveKeepList', 'Save keep-list')}</button></div>
          </div>
        </details>
      {/if}
    </div>
  </div>

  {#if healReport && !healDismissed && (healReport.status !== 'skipped')}
    <div class="panel" style="max-width:740px;margin-bottom:16px">
      <div class="panel-h">
        <h2>{tr('firmware.healTitle', 'Post-upgrade restore report')}</h2>
        <span class="statechip {healReport.status === 'ok' ? 'st-ok' : healReport.status === 'partial' ? 'st-warn' : 'st-crit'}">
          {healReport.status === 'ok' ? tr('firmware.healOk', 'Complete') : healReport.status === 'partial' ? tr('firmware.healPartial', 'Partial') : tr('firmware.healFailed', 'Needs attention')}
        </span>
        <button class="btn sm" style="margin-left:auto" on:click={() => (healDismissed = true)}>{tr('common.dismiss', 'Dismiss')}</button>
      </div>
      <div class="panel-b">
        <p class="hint" style="margin:0 0 8px">
          {tr('firmware.healTime', 'Last run: {time}', { time: healReport.ts ? new Date(healReport.ts * 1000).toLocaleString() : '—' })}
        </p>
        {#if healReport.reinstalled.length > 0}
          <p style="margin:0 0 6px;font-size:13px"><b>{tr('firmware.healReinstalled', 'Reinstalled:')}</b> <span class="mono">{healReport.reinstalled.join(', ')}</span></p>
        {/if}
        {#if healReport.missing.length > 0}
          <p style="margin:0 0 6px;font-size:13px;color:var(--warn-text)"><b>{tr('firmware.healMissing', 'Still missing:')}</b> <span class="mono">{healReport.missing.join(', ')}</span></p>
        {/if}
        {#if healReport.errors.length > 0}
          <p style="margin:0;font-size:13px;color:var(--crit-text)">{healReport.errors.join(' · ')}</p>
        {/if}
      </div>
    </div>
  {/if}

  {#if !$session.readOnly}
    <SnapshotsPanel />

    <div class="panel" style="max-width:740px;margin-bottom:16px">
      <div class="panel-h"><h2>{tr('firmware.upgradeFirmware', 'Upgrade Firmware')}</h2><span class="sub">{tr('firmware.sysupgrade', 'sysupgrade')}</span></div>
      <div class="panel-b">
      <div class="caution" style="margin-bottom:16px">
        <span><b>{tr('firmware.flashingReplacesTheRouterS', 'Flashing replaces the router\'s software.')}</b> {tr('firmware.useOnlyASysupgradeImage', 'Use only a sysupgrade image built for')} <span class="mono">{info?.model}</span>{tr('firmware.doNotPowerOffWhile', '. Do not power off while flashing.')}</span>
      </div>

      {#if stage === 'flashing'}
        <p style="margin:0"><b>{tr('firmware.flashingInProgress', 'Flashing in progress…')}</b></p>
        <p class="hint" style="margin:6px 0 0">{tr('firmware.theRouterIsWritingThe', 'The router is writing the image and will reboot.')}</p>
      {:else}
        <div class="form-row"><div class="lbl">{tr('firmware.firmwareImage', 'Firmware image')}<Help text={tr('firmware.theSysupgradeImageForYour', 'The sysupgrade image for your exact model (*-sysupgrade.bin / .itb).')} /></div>
          <div class="ctl"><label class="btn" style="cursor:pointer">{tr('firmware.chooseFile', 'Choose file')}<input type="file" aria-label={tr('firmware.firmwareImage', 'Firmware image')} accept=".bin,.img,.gz,.itb" on:change={onFile} style="display:none" /></label>
            <span class="hint" style="overflow-wrap:anywhere">{file ? file.name + (sizeStr ? ` · ${sizeStr}` : '') : tr('firmware.noFileChosen', 'No file chosen')}</span></div></div>

        {#if validMsg}
          <div class="form-row" style="border:0"><div class="lbl"></div><div class="ctl">
            <span style="color:{stage === 'ready' ? 'var(--good)' : 'var(--crit)'}">{validMsg}</span>
          </div></div>
        {/if}

        {#if stage === 'ready' || stage === 'invalid'}
          <div class="form-row"><div class="lbl">{tr('firmware.keepSettings', 'Keep settings')}</div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={keep} /><span class="track"></span><span class="knob"></span></label></div></div>
        {/if}

        <div class="form-actions">
          {#if stage === 'ready'}
            <button class="btn" on:click={cancel}>{tr('common.cancel', 'Cancel')}</button>
            <button class="btn danger" on:click={doFlash}>{tr('firmware.flashNow', 'Flash now')}</button>
          {:else if stage === 'invalid'}
            <button class="btn" on:click={cancel}>{tr('firmware.chooseAnotherFile', 'Choose another file')}</button>
          {:else}
            <button class="btn primary" on:click={uploadAndCheck} disabled={!file || stage === 'checking'}>
              {stage === 'checking' ? tr('firmware.uploadingChecking', 'Uploading & checking…') : tr('firmware.uploadVerify', 'Upload & verify')}
            </button>
          {/if}
        </div>
      {/if}
    </div></div>

    <div class="panel" style="max-width:740px">
      <div class="panel-h"><h2>{tr('firmware.factoryReset2', 'Factory Reset')}</h2></div>
      <div class="panel-b" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <span class="hint">{tr('firmware.eraseAllCustomSettingsWi', 'Erase all custom settings, Wi-Fi names, and packages, restoring clean OpenWrt defaults.')}</span>
        <button class="btn danger" on:click={() => (resetOpen = true)}>{tr('firmware.factoryReset', 'Factory reset…')}</button>
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={[
    { what: 'Download backup, restore archive, keep-list paths, flash firmware & factory reset', luci: 'System → Backup / Flash Firmware', config: '/etc/sysupgrade.conf' }
  ]} />
{/if}

<Modal
  open={!!restoreFile}
  title={tr('firmware.restoreSettingsBackup', 'Restore settings backup?')}
  message={`Restore "${restoreFile?.name ?? ''}"? The router will replace its current configuration and reboot.`}
  confirmLabel={tr('firmware.restoreReboot', 'Restore & Reboot')}
  danger={true}
  onCancel={() => (restoreFile = null)}
  onConfirm={confirmRestore}
/>

<Modal
  open={resetOpen}
  title={tr('firmware.factoryResetRouter', 'Factory Reset Router?')}
  message={tr('firmware.thisPermanentlyWipesAllSettings', 'This permanently wipes all settings, passwords, Wi-Fi networks, and installed packages. The router will reboot to 192.168.1.1.')}
  confirmLabel={tr('firmware.eraseReset', 'Erase & Reset')}
  danger={true}
  requireText="RESET"
  {busy}
  onCancel={() => (resetOpen = false)}
  onConfirm={doFactoryReset}
/>
