<script lang="ts">
  // Snapshot copies on a USB drive (U-SNAP-MORE): copy the latest snapshot by hand or every new one,
  // and restore one of the copies on the drive.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import {
    copySnapshotToUsb,
    loadUsbState,
    readUsbSnapshot,
    saveUsbAuto,
    type ImportedSnapshot,
    type UsbState
  } from '../../lib/snapshotCopies';

  import Icon from '../Icon.svelte';
  import SnapshotSource from './SnapshotSource.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    latestId: string;
    readOnly: boolean;
    onRead: (s: ImportedSnapshot, origin: string) => void;
  }
  let { latestId, readOnly, onRead }: Props = $props();

  const uid = $props.id();
  let usb = $state<UsbState | null>(null);
  let error = $state('');
  let busy = $state(false);
  let mount = $state('');

  const drive = $derived(usb?.targets.find((t) => t.mount === mount) ?? usb?.targets[0] ?? null);

  async function load() {
    error = '';
    try {
      usb = await loadUsbState();
      if (!usb.targets.some((t) => t.mount === mount)) mount = usb.autoMount || usb.targets[0]?.mount || '';
    } catch (e) {
      error = errorText(e, tr('firmware.usbLoadFailed', 'Could not check for USB drives.'));
    }
  }
  onMount(load);

  async function run(fn: () => Promise<void>, ok: string) {
    busy = true;
    try {
      await fn();
      toast(ok, 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('firmware.usbFailed', 'The USB drive could not be used.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function restore(name: string) {
    if (!drive) return;
    busy = true;
    try {
      onRead(
        await readUsbSnapshot(drive.mount, name),
        tr('firmware.usbOrigin', 'USB drive {mount}', { mount: drive.mount })
      );
    } catch (e) {
      toast(errorText(e, tr('firmware.usbFailed', 'The USB drive could not be used.')), 'error');
    } finally {
      busy = false;
    }
  }

  const status = $derived.by(() => {
    if (error) return tr('firmware.usbUnread', 'Could not be checked');
    if (!usb) return tr('firmware.usbChecking', 'Looking for USB drives…');
    if (!drive) return tr('firmware.usbNoDrive', 'No drive found');
    const n = drive.copies.length;
    const copies =
      n === 0
        ? tr('firmware.usbNoCopies', 'no copies yet')
        : n === 1
          ? tr('firmware.usbOneCopy', '1 copy')
          : tr('firmware.usbCopies', '{n} copies', { n });
    return `${drive.mount} (${drive.fs}), ${copies}`;
  });

  const stamp = (id: string) => new Date(Number(id.split('-')[0]) * 1000).toLocaleString();
</script>

<SnapshotSource icon="i-usb" title={tr('firmware.usbTitle', 'USB drive')} {status}>
  {#if error}
    <p class="sc-err" role="alert">{error}</p>
  {:else if !usb}
    <Loading at="snapshot-usb" line label={tr('firmware.usbChecking', 'Looking for USB drives…')} />
  {:else if usb.targets.length === 0}
    <p class="hint">
      {tr(
        'firmware.usbNone',
        'No writable USB drive found. Plug one in (it must be mounted under /mnt, e.g. with block-mount and a filesystem driver), then Refresh.'
      )}
    </p>
  {:else}
    {#if usb.targets.length > 1}
      <div class="sc-row">
        <label for="{uid}-drive">{tr('firmware.usbDrive', 'Drive')}</label>
        <select id="{uid}-drive" bind:value={mount}>
          {#each usb.targets as t (t.mount)}<option value={t.mount}>{t.mount} ({t.fs})</option>{/each}
        </select>
      </div>
    {/if}
    {#if !readOnly && drive}
      <div class="sc-acts">
        <button
          class="btn sm"
          type="button"
          disabled={busy || !latestId}
          onclick={() =>
            run(
              () => copySnapshotToUsb(latestId, drive.mount),
              tr('firmware.usbCopied', 'Latest snapshot copied to the USB drive.')
            )}
        >
          {tr('firmware.usbCopy', 'Copy latest snapshot to USB')}
        </button>
        <label class="sc-auto">
          <input
            type="checkbox"
            checked={usb.auto}
            disabled={busy}
            onchange={(e) => {
              const on = (e.currentTarget as HTMLInputElement).checked;
              void run(
                () => saveUsbAuto(on, drive.mount),
                on
                  ? tr('firmware.usbAutoOn', 'Every new snapshot is now also copied to the USB drive.')
                  : tr('firmware.usbAutoOff', 'New snapshots are no longer copied to USB.')
              );
            }}
          />
          {tr('firmware.usbAuto', 'Copy every new snapshot to USB')}
        </label>
      </div>
    {/if}
    {#if drive && drive.copies.length > 0}
      <ul class="sc-list">
        {#each [...drive.copies].reverse() as id (id)}
          <li>
            <span>{stamp(id)}</span>
            {#if !readOnly}
              <button class="btn sm" type="button" disabled={busy} onclick={() => restore(id)}>
                {tr('firmware.previewRestore', 'Restore…')}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {:else if drive}
      <p class="hint">{tr('firmware.usbEmpty', 'No snapshots on this drive yet (it keeps the last 5).')}</p>
    {/if}
  {/if}
  <div class="sc-acts">
    <button class="btn sm" type="button" onclick={load} disabled={busy}>
      <Icon name="i-refresh" size={14} />
      {tr('common.refresh', 'Refresh')}
    </button>
  </div>
</SnapshotSource>
