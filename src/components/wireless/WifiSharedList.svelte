<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless → Unified Wi-Fi, first card: share QR, edit or delete a Wi-Fi name on every band.
  // Each change is applied under the page's rollback confirm (`onApplied`).
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import QrCode from '../QrCode.svelte';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { isSsidValid } from '../../lib/validate';
  import { wifiQrPayload } from '../../lib/qr';
  import {
    ENC_OPTIONS,
    deleteSharedSsidAcrossRadios,
    keyProblem,
    updateSharedSsidAcrossRadios,
    type WifiRadio,
    type WifiSsid
  } from '../../lib/wireless';
  import { deleteSsidWarnings } from '../../lib/wirelessRun';
  import { newRadioEdit, radioEditProblem, stageRadioEdit, type RadioEdit } from '../../lib/wifiRadioEdit';
  import WifiRadioFields from './WifiRadioFields.svelte';
  import { mainOnEveryRadio } from '../../lib/wifiOwner';
  import { deletesLastMainNetwork } from '../../lib/wirelessView';

  interface Props {
    radios: WifiRadio[];
    /** ISO codes and names the driver knows. */
    countries: { code: string; name: string }[];
    managedByGateway: boolean;
    /** This router is the mesh Gateway (U-MESH-EMPTY delete warning). */
    meshGateway?: boolean;
    busy: boolean;
    /** Re-read, optionally check that every band broadcasts, and start the rollback confirm. */
    onApplied: (label: string, verify: boolean) => Promise<void>;
  }

  let { radios, countries, managedByGateway, meshGateway = false, busy = $bindable(), onApplied }: Props = $props();

  let editSharedOrig = $state('');
  let editSharedSsid = $state('');
  let editSharedEnc = $state('sae-mixed');
  let editSharedKey = $state('');
  let radioEdit = $state<RadioEdit>(newRadioEdit());
  let syncQrTarget = $state<WifiSsid | null>(null);
  let deleteSharedTarget = $state('');
  /** null while it is being checked. */
  let deleteWarnings = $state<string[] | null>([]);

  const sharedSsids = $derived(mainOnEveryRadio(radios));
  const editSharedInvalid = $derived(
    !isSsidValid(editSharedSsid.trim()) ||
      Boolean(keyProblem(editSharedEnc, editSharedKey) || radioEditProblem(radios, radioEdit))
  );

  function openEditShared(sh: WifiSsid) {
    editSharedOrig = sh.ssid;
    editSharedSsid = sh.ssid;
    editSharedEnc = sh.encryption || 'sae-mixed';
    editSharedKey = sh.key;
    radioEdit = newRadioEdit();
  }

  async function saveEditShared() {
    const nextName = editSharedSsid.trim();
    if (!isSsidValid(nextName)) {
      toast(tr('wifiSharedList.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes'), 'error');
      return;
    }
    const bad = keyProblem(editSharedEnc, editSharedKey);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    busy = true;
    try {
      await updateSharedSsidAcrossRadios(
        radios,
        editSharedOrig,
        nextName,
        editSharedEnc,
        editSharedKey,
        undefined,
        (c) => stageRadioEdit(radios, radioEdit, c)
      );
      editSharedOrig = '';
      await onApplied(`Updated "${nextName}" on all bands`, true);
    } catch (e: unknown) {
      toast((e instanceof Error && e.message) || 'Could not update shared Wi-Fi', 'error');
    } finally {
      busy = false;
    }
  }

  function askDeleteShared(name: string) {
    deleteSharedTarget = name;
    deleteWarnings = null;
    void deleteSsidWarnings(radios, (s) => s.ssid === name)
      .catch(() => [])
      .then((w) => {
        if (deleteSharedTarget === name) deleteWarnings = w;
      });
  }

  async function confirmDeleteShared() {
    if (!deleteSharedTarget) return;
    busy = true;
    try {
      await deleteSharedSsidAcrossRadios(radios, deleteSharedTarget);
      deleteSharedTarget = '';
      await onApplied('Removed shared Wi-Fi from all bands', false);
    } catch {
      toast(tr('wifiSharedList.couldNotRemoveSharedWi', 'Could not remove shared Wi-Fi network'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if sharedSsids.length}
  <div class="panel u-max-w-820 u-mb-16">
    <div class="panel-h">
      <h2>
        {tr('wireless.unifiedWiFi', 'Unified Wi-Fi')}
        <span class="cnt-pill">{sharedSsids.length}</span>
      </h2>
      {#if managedByGateway}<span class="statechip st-ok">
          {tr('common.managedByGateway', 'Managed by Gateway')}
        </span>{/if}
    </div>
    <div class="panel-b">
      {#each sharedSsids as sh (sh.ssid)}
        <div class="shared-row">
          <div class="u-min-w-0">
            <b class="u-fs-14">{sh.ssid}</b>
            <div class="hint mono">{ENC_OPTIONS.find((e) => e.v === sh.encryption)?.label ?? sh.encryption}</div>
          </div>
          <div class="u-flex u-gap-8 u-flex-wrap">
            <button class="btn sm" type="button" onclick={() => (syncQrTarget = sh)}>
              <Icon name="i-qr" size={14} />
              {tr('common.shareQr', 'Share QR')}
            </button>
            {#if !$session.readOnly && !managedByGateway}
              <button class="btn sm" type="button" onclick={() => openEditShared(sh)}>
                <Icon name="i-edit" size={14} />
                {tr('common.edit', 'Edit')}
              </button>
              <button class="btn sm danger" type="button" onclick={() => askDeleteShared(sh.ssid)}>
                <Icon name="i-trash" size={14} />
                {tr('common.deleteSsid', 'Delete SSID')}
              </button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>
{/if}

<Modal
  open={!!syncQrTarget}
  title={tr('wifiSharedList.joinSharedWiFiVia', 'Join Shared Wi-Fi via QR Code')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={() => {
    syncQrTarget = null;
  }}
  onCancel={() => (syncQrTarget = null)}
>
  {#if syncQrTarget}
    <div class="u-grid u-justify-items-center u-gap-12 u-p-6-0-10">
      <QrCode
        value={wifiQrPayload(syncQrTarget.ssid, syncQrTarget.key, syncQrTarget.encryption, syncQrTarget.hidden)}
        label={`Wi-Fi QR code for ${syncQrTarget.ssid}`}
      />
      <div class="mono u-fs-13 u-fw-700">{syncQrTarget.ssid}</div>
      <div class="hint">
        {tr('wifiSharedList.pointAPhoneCameraAt', 'Point a phone camera at this code to connect automatically.')}
      </div>
    </div>
  {/if}
</Modal>

<Modal
  open={!!editSharedOrig}
  title={tr('wifiSharedList.editOnAllBands', "Edit '{editSharedOrig}' on all bands", { editSharedOrig })}
  confirmLabel={tr('wifiSharedList.saveOnAllBands', 'Save on all bands')}
  {busy}
  confirmDisabled={editSharedInvalid}
  onConfirm={saveEditShared}
  onCancel={() => (editSharedOrig = '')}
>
  <div class="u-grid u-gap-10 u-mb-10">
    <div>
      <label class="hint" for="es-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label><input
        id="es-ssid"
        type="text"
        bind:value={editSharedSsid}
        class="u-w-100p"
      />
    </div>
    <div>
      <label class="hint" for="es-enc">{tr('common.security', 'Security')}</label><select
        id="es-enc"
        bind:value={editSharedEnc}
        class="u-w-100p"
      >
        {#each ENC_OPTIONS as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
      </select>
    </div>
    {#if editSharedEnc !== 'none' && editSharedEnc !== 'owe'}
      <div>
        <label class="hint" for="es-key">{tr('common.password', 'Password')}</label><PasswordInput
          id="es-key"
          bind:value={editSharedKey}
          policy={true}
          style="width:100%"
        />
      </div>
    {/if}
    <WifiRadioFields {radios} {countries} bind:edit={radioEdit} id="uw-edit" stacked />
  </div>
</Modal>

<Modal
  open={!!deleteSharedTarget}
  title={tr('wifiSharedList.deleteSharedWiFiFrom', 'Delete shared Wi-Fi from all bands?')}
  message={tr(
    'wifiSharedList.thisRemovesFromEveryBand',
    'This removes {deleteSharedTarget} from every band while keeping your other Wi-Fi networks untouched.',
    { deleteSharedTarget }
  ) +
    (meshGateway && deletesLastMainNetwork(radios, (x) => x.ssid === deleteSharedTarget)
      ? ' ' + tr('wireless.lastMainNetworkAdopted', 'This is the last main Wi-Fi network, so Adopted APs stop broadcasting main Wi-Fi too.')
      : '') +
    (deleteWarnings?.length ? ' ' + deleteWarnings.join(' ') : '')}
  confirmLabel={tr('wifiSharedList.deleteFromAllBands', 'Delete from all bands')}
  confirmDisabled={deleteWarnings === null}
  danger={true}
  {busy}
  onConfirm={confirmDeleteShared}
  onCancel={() => (deleteSharedTarget = '')}
/>

<style>
  .shared-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 12px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .shared-row:last-child {
    border-bottom: 0;
  }
</style>
