<script lang="ts">
  // Beacons (Gateway) → Add another router: the Join code and the Pairing PIN or sync key to type on the new router.
  import Icon from '../Icon.svelte';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { call } from '../../lib/ubus';
  import { newSyncKey, type MeshStatus } from '../../lib/beaconsView';

  interface Props {
    meshStatus: MeshStatus | null;
    codeCountdown: number;
    syncKey: string;
    pairMode: '' | 'auto' | 'pin';
    /** Show the sync key (FM4P code) instead of the Pairing PIN. */
    useFm4: boolean;
    displayedJoinCode: string;
  }

  let {
    meshStatus = $bindable(),
    codeCountdown = $bindable(),
    syncKey = $bindable(),
    pairMode,
    useFm4,
    displayedJoinCode
  }: Props = $props();

  let rotatingPin = $state(false);
  let joinCodeEl = $state<HTMLInputElement | null>(null);
  let showGatewayPin = $state(false);
  let showSyncKey = $state(false);

  async function copyText(val: string, label: string) {
    const clean = val.trim();
    if (!clean) {
      toast(`No ${label.toLowerCase()} available`, 'info');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        toast(`${label} copied`, 'success');
        return;
      }
    } catch {
      // Fallback below
    }
    if (label === 'Join code' && joinCodeEl) {
      joinCodeEl.focus();
      joinCodeEl.select();
    }
    try {
      if (typeof document !== 'undefined' && document.execCommand?.('copy')) {
        toast(`${label} copied`, 'success');
        return;
      }
    } catch {
      // Ignore fallback error
    }
    toast(`Select and copy the ${label.toLowerCase()}`, 'info');
  }

  async function rotatePinAndCode() {
    if ($session.readOnly || rotatingPin) return;
    rotatingPin = true;
    try {
      const r = await call<{ ok?: boolean; pin?: string; join_code?: string; join_code_iat?: number }>(
        'flux.mesh',
        'rotate_pin',
        {},
        { retries: 0 }
      );
      if (r?.ok) {
        meshStatus = {
          ...meshStatus,
          pin: r.pin,
          join_code: r.join_code,
          join_code_iat: r.join_code_iat,
          pin_missing: false
        };
        codeCountdown = 30;
        syncKey = newSyncKey();
        toast('New pairing PIN, sync key and Join code generated', 'success');
      }
    } catch (err) {
      toast(errorText(err, 'Could not rotate pairing PIN'), 'error');
    } finally {
      rotatingPin = false;
    }
  }
</script>

<div class="form-row">
  <label class="lbl" for="beacon-join-code">Join code<small>encrypted · rotates every 30s</small></label>
  <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
    <input
      id="beacon-join-code"
      bind:this={joinCodeEl}
      type="text"
      class="mono"
      readonly
      value={displayedJoinCode}
      style="flex:1 1 0;min-width:0"
    />
    <button
      class="btn icon-only"
      type="button"
      title="Generate fresh Join code &amp; Pairing PIN"
      aria-label="Generate fresh Join code and Pairing PIN"
      disabled={rotatingPin || $session.readOnly}
      onclick={rotatePinAndCode}
    >
      <Icon name="i-refresh" size={15} />
    </button>
    <button
      class="btn"
      type="button"
      style="min-width:86px;justify-content:center;flex:0 0 auto"
      onclick={() => copyText(displayedJoinCode, 'Join code')}
    >
      Copy
    </button>
  </div>
</div>

{#if meshStatus?.pin_missing}
  <div class="caution" style="margin-top:12px">
    <span>
      <b>No pairing PIN yet.</b> Press <b>Generate</b> (the refresh button) to create a PIN and join code.
    </span>
  </div>
{/if}

{#if useFm4}
  <div class="form-row" style="border:0;padding-bottom:0">
    <label class="lbl" for="beacon-sync-key">
      Sync key<small>enter this instead of the PIN · stays in this tab only</small>
    </label>
    <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
      <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
        <input
          id="beacon-sync-key"
          type={showSyncKey ? 'text' : 'password'}
          class="mono"
          readonly
          value={syncKey}
          style="width:100%;padding-right:38px"
        />
        <button
          type="button"
          class="field-btn"
          aria-label={showSyncKey ? 'Hide sync key' : 'Show sync key'}
          title={showSyncKey ? 'Hide' : 'Show'}
          onclick={() => (showSyncKey = !showSyncKey)}
        >
          <Icon name={showSyncKey ? 'i-eye-off' : 'i-eye'} size={16} />
        </button>
      </div>
      <button
        class="btn icon-only"
        type="button"
        title="Generate fresh sync key, Pairing PIN &amp; Join code"
        aria-label="Generate fresh sync key, Pairing PIN and Join code"
        disabled={rotatingPin || $session.readOnly}
        onclick={rotatePinAndCode}
      >
        <Icon name="i-refresh" size={15} />
      </button>
      <button
        class="btn"
        type="button"
        style="min-width:86px;justify-content:center;flex:0 0 auto"
        onclick={() => copyText(syncKey, 'Sync key')}
      >
        Copy
      </button>
    </div>
  </div>
{:else}
  <div class="form-row" style="border:0;padding-bottom:0">
    <label class="lbl" for="beacon-pair-pin">
      8-digit Pairing PIN<small>required to decrypt join codes</small>
    </label>
    <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
      <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
        <input
          id="beacon-pair-pin"
          type={showGatewayPin ? 'text' : 'password'}
          class="mono"
          readonly
          value={meshStatus?.pin || '••••••••'}
          style="width:100%;padding-right:38px"
        />
        <button
          type="button"
          class="field-btn"
          aria-label={showGatewayPin ? 'Hide Pairing PIN' : 'Show Pairing PIN'}
          title={showGatewayPin ? 'Hide' : 'Show'}
          onclick={() => (showGatewayPin = !showGatewayPin)}
        >
          <Icon name={showGatewayPin ? 'i-eye-off' : 'i-eye'} size={16} />
        </button>
      </div>
      <button
        class="btn icon-only"
        type="button"
        title="Generate fresh Pairing PIN &amp; Join code"
        aria-label="Generate fresh Pairing PIN and Join code"
        disabled={rotatingPin || $session.readOnly}
        onclick={rotatePinAndCode}
      >
        <Icon name="i-refresh" size={15} />
      </button>
      <button
        class="btn"
        type="button"
        style="min-width:86px;justify-content:center;flex:0 0 auto"
        onclick={() => copyText(meshStatus?.pin || '', 'Pairing PIN')}
      >
        Copy
      </button>
    </div>
  </div>
{/if}

{#if pairMode === 'auto'}
  <p class="hint" style="margin:10px 0 0">
    Share the code and the sync key separately where you can: the code alone reveals nothing.
  </p>
{/if}
