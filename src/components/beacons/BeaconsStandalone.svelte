<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (standalone router): become the Gateway, or join an existing mesh with a Join code.
  import Icon from '../Icon.svelte';
  import BeaconsJoinModal from './BeaconsJoinModal.svelte';
  import type { ApState } from '../../lib/apMode';
  import { joinSecretKind } from '../../lib/meshCrypto';
  import type { ClockSyncResult } from '../../lib/timeSync';
  import { go, session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { call } from '../../lib/ubus';
  import { checkLocalRadios } from '../../lib/meshSync';
  import { SECRET_UI, cleanPastedSecret, type MeshInfo } from '../../lib/beaconsView';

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
  let joinPinInput = $state('');
  let joinInputEl = $state<HTMLInputElement | null>(null);
  let joinPinEl = $state<HTMLInputElement | null>(null);
  let showJoinPin = $state(false);
  // Neutral until a code is pasted: FM4P codes need the Sync key, FM3 codes the Pairing PIN.
  let joinSecret = $derived<'sync_key' | 'pin' | 'unknown'>(
    joinCodeInput.trim() ? joinSecretKind(joinCodeInput) : 'unknown'
  );
  let secretUi = $derived(SECRET_UI[joinSecret]);

  function applyPastedValue(which: 'code' | 'pin', raw: string) {
    if (!raw.trim()) {
      toast(tr('beaconsStandalone.clipboardIsEmpty', 'Clipboard is empty'), 'info');
      return;
    }
    if (which === 'code') {
      joinCodeInput = cleanPastedSecret('code', raw, 'pin');
      toast(tr('beaconsStandalone.pastedJoinCode', 'Pasted Join code'), 'success');
    } else if (joinSecretKind(joinCodeInput) === 'sync_key') {
      joinPinInput = cleanPastedSecret('pin', raw, 'sync_key');
      toast(tr('beaconsStandalone.pastedSyncKey', 'Pasted sync key'), 'success');
    } else {
      joinPinInput = cleanPastedSecret('pin', raw, 'pin');
      toast(tr('beaconsStandalone.pasted8DigitPin', 'Pasted 8-digit PIN'), 'success');
    }
  }

  async function pasteFromClipboard(which: 'code' | 'pin') {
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
    const el = which === 'code' ? joinInputEl : joinPinEl;
    if (el) {
      el.focus();
      el.select();
    }
    toast(tr('beaconsStandalone.clipboardBlockedOverHttpPress', 'Clipboard blocked over HTTP — press Ctrl+V (or Cmd+V) to replace'), 'info');
  }
  function onPasteEvent(which: 'code' | 'pin', e: ClipboardEvent) {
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

<div class="panel" style="margin-bottom:16px">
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
      <p style="margin:0 0 6px"><b>{tr('beaconsStandalone.thisRouterIsCurrentlyStandalone', 'This router is currently standalone.')}</b></p>
      <p class="hint" style="margin:0 0 14px">
        {tr('beaconsStandalone.makeThisRouterTheMesh', 'Make this router the mesh Gateway to generate a PIN-protected Join code for adding satellite routers.')}
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button
          class="btn primary"
          type="button"
          disabled={promoting || joining || $session.readOnly}
          onclick={makeMainRouter}
        >
          {promoting ? tr('beaconsStandalone.settingUp', 'Setting up…') : tr('beaconsStandalone.makeThisTheGateway', 'Make this the Gateway')}
        </button>
        <button class="btn" type="button" onclick={() => go('hub-wifi', 'mesh')}>{tr('beaconsStandalone.openMeshWiFi', 'Open Mesh Wi-Fi ›')}</button>
      </div>
    </div>
  {/if}
</div>

<div class="panel" style="margin-bottom:16px">
  <div class="panel-h">
    <h2>{tr('beaconsStandalone.joinAnExistingMesh', 'Join an existing mesh')}</h2>
    <span class="sub">{tr('beaconsStandalone.forASatelliteRouter', 'for a satellite router')}</span>
  </div>
  <div class="panel-b">
    <div class="form-row" style="padding-bottom:8px">
      <label class="lbl" for="beacon-join-input">{tr('common.joinCode', 'Join code')}<small>{tr('beaconsStandalone.fromTheGatewaySBeacons', 'from the Gateway’s Beacons page')}</small></label>
      <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
        <input
          id="beacon-join-input"
          bind:this={joinInputEl}
          type="text"
          class="mono"
          bind:value={joinCodeInput}
          placeholder={tr('beaconsStandalone.pasteJoinCodeFm3Fm4p', 'Paste join code (FM3 / FM4P)')}
          disabled={joining || promoting || previewingJoin || $session.readOnly}
          onpaste={(e) => onPasteEvent('code', e)}
          style="flex:1 1 0;min-width:0"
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

    <div class="form-row" style="border:0;padding-bottom:8px">
      <label class="lbl" for="beacon-join-pin">{secretUi.label}<small>{tr('beaconsStandalone.shownOnTheGateway', 'shown on the Gateway')}</small></label>
      <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
        <div style="position:relative;flex:1 1 0;min-width:0;max-width:260px;display:flex;align-items:center">
          <input
            id="beacon-join-pin"
            bind:this={joinPinEl}
            type={showJoinPin ? 'text' : 'password'}
            inputmode={secretUi.inputmode}
            maxlength={secretUi.maxlength}
            autocapitalize="characters"
            spellcheck="false"
            class="mono"
            bind:value={joinPinInput}
            placeholder={secretUi.placeholder}
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            onpaste={(e) => onPasteEvent('pin', e)}
            style="width:100%;padding-right:38px"
          />
          <button
            type="button"
            class="field-btn"
            aria-label={`${showJoinPin ? 'Hide' : 'Show'} ${secretUi.noun}`}
            title={showJoinPin ? tr('common.hide', 'Hide') : tr('beaconsStandalone.show', 'Show')}
            onclick={() => (showJoinPin = !showJoinPin)}
          >
            <Icon name={showJoinPin ? 'i-eye-off' : 'i-eye'} size={16} />
          </button>
        </div>
        <button
          class="btn icon-only"
          type="button"
          title={`Paste ${secretUi.noun} (replaces current value)`}
          aria-label={`Paste ${secretUi.noun}`}
          disabled={joining || promoting || previewingJoin || $session.readOnly}
          onclick={() => void pasteFromClipboard('pin')}
        >
          <Icon name="i-paste" size={15} />
        </button>
        <button
          class="btn primary"
          type="button"
          style="min-width:96px;flex:0 0 auto"
          disabled={joining || promoting || previewingJoin || $session.readOnly || !joinCodeInput.trim()}
          onclick={() => void joinModal?.openJoinModal()}
        >
          {previewingJoin ? tr('common.checking', 'Checking…') : joining ? tr('beaconsStandalone.working', 'Working…') : tr('beaconsStandalone.join', 'Join')}
        </button>
      </div>
    </div>

    <div class="hint" style="margin-top:4px">
      {tr('beaconsStandalone.clicking', 'Clicking')} <b>{tr('beaconsStandalone.join', 'Join')}</b> {tr('beaconsStandalone.verifiesClockSyncDecryptsThe', 'verifies clock sync, decrypts the code using your 8-digit PIN, and lets you choose')}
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
  bind:joinPinInput
  bind:joining
  bind:previewingJoin
  {promoting}
  {load}
/>
