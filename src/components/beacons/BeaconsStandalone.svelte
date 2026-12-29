<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (standalone router): become the Gateway, or join an existing mesh with a Join code.
  import Icon from '../Icon.svelte';
  import BeaconsJoinModal from './BeaconsJoinModal.svelte';
  import type { ApState } from '../../lib/apMode';
  import type { ClockSyncResult } from '../../lib/timeSync';
  import { go, session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { call } from '../../lib/ubus';
  import { checkLocalRadios } from '../../lib/meshSync';
  import { JOIN_KEY_SHAPE } from '../../lib/meshCrypto';
  import { cleanPastedSecret, type MeshInfo } from '../../lib/beaconsView';

  interface Props {
    showAddRouter: boolean;
    meshInfo: MeshInfo;
    apState: ApState | null;
    clockBanner: ClockSyncResult | null;
    joinModalOpen: boolean;
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
  }

  let {
    showAddRouter = $bindable(),
    meshInfo,
    apState,
    clockBanner = $bindable(),
    joinModalOpen = $bindable(),
    load
  }: Props = $props();

  let joinModal = $state<ReturnType<typeof BeaconsJoinModal>>();
  let joining = $state(false);
  let promoting = $state(false);
  let previewingJoin = $state(false);
  let joinCodeInput = $state('');
  let joinKeyInput = $state('');
  let joinInputEl = $state<HTMLInputElement | null>(null);
  let joinKeyEl = $state<HTMLInputElement | null>(null);
  let showJoinKey = $state(false);

  function applyPastedValue(which: 'code' | 'key', raw: string) {
    if (!raw.trim()) {
      toast(tr('beaconsStandalone.clipboardIsEmpty', 'Clipboard is empty'), 'info');
      return;
    }
    if (which === 'code') {
      joinCodeInput = cleanPastedSecret('code', raw);
      toast(tr('beaconsStandalone.pastedJoinCode', 'Pasted Join code'), 'success');
    } else {
      joinKeyInput = cleanPastedSecret('key', raw);
      toast(tr('beaconsStandalone.pastedKey', 'Pasted one-time key'), 'success');
    }
  }

  async function pasteFromClipboard(which: 'code' | 'key') {
    if ($session.readOnly || joining || promoting || previewingJoin) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        applyPastedValue(which, txt);
        return;
      }
    } catch {
      // Clipboard API requires HTTPS/permission; focus and select so Ctrl+V/Cmd+V replaces cleanly
    }
    const el = which === 'code' ? joinInputEl : joinKeyEl;
    if (el) {
      el.focus();
      el.select();
    }
    toast(tr('beaconsStandalone.clipboardBlockedOverHttpPress', 'Clipboard blocked over HTTP — press Ctrl+V (or Cmd+V) to replace'), 'info');
  }
  function onPasteEvent(which: 'code' | 'key', e: ClipboardEvent) {
    const txt = e.clipboardData?.getData('text');
    if (txt == null) return;
    e.preventDefault();
    applyPastedValue(which, txt);
  }
  async function makeMainRouter() {
    if ($session.readOnly || promoting || joining) return;
    promoting = true;
    try {
      await call('flux.mesh', 'set_role', { role: 'controller', backhaul: 'wired' }, { retries: 0 });
      toast(tr('beaconsStandalone.thisRouterIsNowThe', 'This router is now the mesh Gateway'), 'success');
      await load();
      // The role change reloads every SSID (802.11r): say so if one did not come back (HIL HW-I2).
      const warns = await checkLocalRadios().catch(() => []);
      if (warns.length) {
        toast(tr('beaconsStandalone.radiosAfterGateway', 'Wi-Fi check after the change: {warnings} Turn that band off and on in Wi-Fi to restart it.', { warnings: warns.join(' ') }), 'warning', 15000);
      }
    } catch (err) {
      toast(errorText(err, tr('beaconsStandalone.couldNotChangeMeshRole', 'Could not change mesh role')), 'error');
    } finally {
      promoting = false;
    }
  }
</script>

<div class="panel u-mb-16">
  <div class="panel-h">
    <h2>{tr('common.addAnotherRouter', 'Add another router')}</h2>
    <span class="sub">{tr('common.extendCoverage', 'extend coverage')}</span>
    <button
      class="btn sm {showAddRouter ? '' : 'primary'}"
      type="button"
      aria-expanded={showAddRouter}
      onclick={() => (showAddRouter = !showAddRouter)}
    >
      {showAddRouter ? tr('common.hide', 'Hide') : tr('common.add', 'Add')}
    </button>
  </div>
  {#if showAddRouter}
    <div class="panel-b">
      <p class="u-m-0-0-6"><b>{tr('beaconsStandalone.thisRouterIsCurrentlyStandalone', 'This router is currently standalone.')}</b></p>
      <p class="hint u-m-0-0-14">
        {tr('beaconsStandalone.makeThisRouterTheMesh', 'Make this router the mesh Gateway to make a Join code for adding satellite routers.')}
      </p>
      <div class="u-flex u-gap-10 u-flex-wrap">
        <button
          class="btn primary"
          type="button"
          disabled={promoting || joining || $session.readOnly}
          onclick={makeMainRouter}
        >
          {promoting ? tr('beaconsStandalone.settingUp', 'Setting up…') : tr('beaconsStandalone.makeThisTheGateway', 'Make this the Gateway')}
        </button>
        <button class="btn" type="button" onclick={() => go('wi-fi-mesh', 'mesh-wi-fi')}>{tr('beaconsStandalone.openMeshWiFi', 'Open Mesh Wi-Fi ›')}</button>
      </div>
    </div>
  {/if}
</div>

<div class="panel u-mb-16">
  <div class="panel-h">
    <h2>{tr('beaconsStandalone.joinAnExistingMesh', 'Join an existing mesh')}</h2>
    <span class="sub">{tr('beaconsStandalone.forASatelliteRouter', 'for a satellite router')}</span>
  </div>
  <div class="panel-b">
    <div class="form-row u-pb-8">
      <label class="lbl" for="beacon-join-input">{tr('common.joinCode', 'Join code')}<small>{tr('beaconsStandalone.fromTheGatewaySBeacons', 'from the Gateway’s Beacons page')}</small></label>
      <div class="ctl u-flex-nowrap u-gap-8 u-w-100p">
        <input
          id="beacon-join-input"
          bind:this={joinInputEl}
          type="text"
          class="mono u-flex-1-1-0 u-min-w-0"
          bind:value={joinCodeInput}
          placeholder={tr('beaconsStandalone.pasteJoinCodeHere', 'Paste join code (FM5…)')}
          disabled={joining || promoting || previewingJoin || $session.readOnly}
          onpaste={(e) => onPasteEvent('code', e)}
        />
        <button
          class="btn icon-only"
          type="button"
          title={tr('beaconsStandalone.pasteJoinCodeReplacesCurrent', 'Paste Join code (replaces current value)')}
          aria-label={tr('beaconsStandalone.pasteJoinCode', 'Paste Join code')}
          disabled={joining || promoting || previewingJoin || $session.readOnly}
          onclick={() => void pasteFromClipboard('code')}
        >
          <Icon name="i-paste" size={15} />
        </button>
      </div>
    </div>

    <div class="form-row u-border-0 u-pb-8">
      <label class="lbl" for="beacon-join-key-input">{tr('common.oneTimeKey', 'One-time key')}<small>{tr('beaconsStandalone.shownWithTheCode', 'shown with the join code')}</small></label>
      <div class="ctl key-row">
        <div class="key-field">
          <input
            id="beacon-join-key-input"
            bind:this={joinKeyEl}
            type={showJoinKey ? 'text' : 'password'}
            maxlength={29}
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            class="mono"
            bind:value={joinKeyInput}
            placeholder={JOIN_KEY_SHAPE}
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            onpaste={(e) => onPasteEvent('key', e)}
          />
          <button
            type="button"
            class="field-btn"
            aria-label={showJoinKey ? tr('beaconsPairingCodes.hideKey', 'Hide one-time key') : tr('beaconsPairingCodes.showKey', 'Show one-time key')}
            title={showJoinKey ? tr('common.hide', 'Hide') : tr('beaconsStandalone.show', 'Show')}
            onclick={() => (showJoinKey = !showJoinKey)}
          >
            <Icon name={showJoinKey ? 'i-eye-off' : 'i-eye'} size={16} />
          </button>
        </div>
        <button
          class="btn icon-only"
          type="button"
          title={tr('beaconsStandalone.pasteKeyReplaces', 'Paste one-time key (replaces current value)')}
          aria-label={tr('beaconsStandalone.pasteKey', 'Paste one-time key')}
          disabled={joining || promoting || previewingJoin || $session.readOnly}
          onclick={() => void pasteFromClipboard('key')}
        >
          <Icon name="i-paste" size={15} />
        </button>
        <button
          class="btn primary u-min-w-96 u-flex-0-0-auto"
          type="button"
          disabled={joining || promoting || previewingJoin || $session.readOnly || !joinCodeInput.trim()}
          onclick={() => void joinModal?.openJoinModal()}
        >
          {previewingJoin ? tr('common.checking', 'Checking…') : joining ? tr('beaconsStandalone.working', 'Working…') : tr('beaconsStandalone.join', 'Join')}
        </button>
      </div>
    </div>

    <div class="hint u-mt-4">
      {tr('beaconsStandalone.clicking', 'Clicking')} <b>{tr('beaconsStandalone.join', 'Join')}</b> {tr('beaconsStandalone.verifiesClockSyncDecryptsThe', 'checks the clock, opens the code with its key, and lets you choose')}
      <b>{tr('common.adopt', 'Adopt')}</b>
      {tr('common.or', 'or')} <b>{tr('common.monitor', 'Monitor')}</b>.
    </div>
  </div>
</div>

<BeaconsJoinModal
  bind:this={joinModal}
  {meshInfo}
  {apState}
  bind:clockBanner
  bind:joinModalOpen
  bind:joinCodeInput
  bind:joinKeyInput
  bind:joining
  bind:previewingJoin
  {promoting}
  {load}
/>

<style>
  /* The key is typed by hand: it keeps its full length on screen and the buttons wrap below it. */
  .key-row {
    gap: 8px;
    width: 100%;
  }
  .key-field {
    position: relative;
    flex: 1 1 290px;
    min-width: 0;
    max-width: 340px;
    display: flex;
    align-items: center;
  }
  .key-field input {
    width: 100%;
    padding-right: 38px;
  }
</style>
