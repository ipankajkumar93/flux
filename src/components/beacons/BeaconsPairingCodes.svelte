<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (Gateway) → Add another router: the Join code and the one-time key to enter on the new router.
  import { copyText as copyToClipboard } from '../../lib/clipboard';
  import Icon from '../Icon.svelte';
  import { toast } from '../../lib/toast';

  interface Props {
    code: string;
    key: string;
    expired: boolean;
    busy: boolean;
    error: string;
    /** Make a new code with a new key. */
    onNew: () => void;
  }

  let { code, key, expired, busy, error, onNew }: Props = $props();

  let codeEl = $state<HTMLInputElement | null>(null);
  let keyEl = $state<HTMLInputElement | null>(null);
  let showKey = $state(false);

  async function copy(val: string, label: string, el: HTMLInputElement | null) {
    if (await copyToClipboard(val)) {
      toast(tr('beaconsPairingCodes.copied', '{label} copied', { label }), 'success');
      return;
    }
    el?.focus();
    el?.select();
    toast(tr('beaconsPairingCodes.selectAndCopyThe', 'Select and copy the {v}', { v: label.toLowerCase() }), 'info');
  }
</script>

{#if error || expired}
  <div class="caution u-mt-12 u-justify-space-between u-flex-wrap u-gap-10" role="alert">
    <span>{error || tr('beaconsPairingCodes.expired', 'This join code has expired. Make a new one to add a router.')}</span>
    <button class="btn sm primary" type="button" disabled={busy} onclick={onNew}>
      {busy ? tr('beaconsPairingCodes.making', 'Making…') : tr('beaconsPairingCodes.newCode', 'New join code')}
    </button>
  </div>
{/if}
{#if !expired && (code || !error)}
  <div class="form-row">
    <label class="lbl" for="beacon-join-code">
      {tr('common.joinCode', 'Join code')}<small>{tr('beaconsPairingCodes.encrypted', 'encrypted · opens only with its key')}</small>
    </label>
    <div class="ctl code-row">
      <input
        id="beacon-join-code"
        bind:this={codeEl}
        type="text"
        class="mono"
        readonly
        value={code}
        placeholder={tr('beaconsPairingCodes.making', 'Making…')}
      />
      <button
        class="btn icon-only"
        type="button"
        title={tr('beaconsPairingCodes.newCodeAndKey', 'New join code and key')}
        aria-label={tr('beaconsPairingCodes.newCodeAndKey', 'New join code and key')}
        disabled={busy}
        onclick={onNew}
      >
        <Icon name="i-refresh" size={15} />
      </button>
      <button class="btn copy" type="button" disabled={!code} onclick={() => copy(code, tr('common.joinCode', 'Join code'), codeEl)}>
        {tr('common.copy', 'Copy')}
      </button>
    </div>
  </div>

  <div class="form-row last">
    <label class="lbl" for="beacon-join-key">
      {tr('common.oneTimeKey', 'One-time key')}<small>{tr('beaconsPairingCodes.newForEveryCode', 'new for every code · never stored')}</small>
    </label>
    <div class="ctl code-row key-row">
      <div class="key-field">
        <input
          id="beacon-join-key"
          bind:this={keyEl}
          type={showKey ? 'text' : 'password'}
          class="mono"
          readonly
          autocomplete="off"
          value={key}
        />
        <button
          type="button"
          class="field-btn"
          aria-label={showKey ? tr('beaconsPairingCodes.hideKey', 'Hide one-time key') : tr('beaconsPairingCodes.showKey', 'Show one-time key')}
          title={showKey ? tr('common.hide', 'Hide') : tr('beaconsPairingCodes.show', 'Show')}
          onclick={() => (showKey = !showKey)}
        >
          <Icon name={showKey ? 'i-eye-off' : 'i-eye'} size={16} />
        </button>
      </div>
      <button class="btn copy" type="button" disabled={!key} onclick={() => copy(key, tr('common.oneTimeKey', 'One-time key'), keyEl)}>
        {tr('common.copy', 'Copy')}
      </button>
    </div>
  </div>

  <p class="hint share">
    {tr('beaconsPairingCodes.shareSeparately', 'Share the code and the key separately where you can: the code alone reveals nothing.')}
  </p>
{/if}

<style>
  .code-row {
    flex-wrap: nowrap;
    gap: 8px;
    width: 100%;
  }
  .code-row > input,
  .key-field {
    flex: 1 1 0;
    min-width: 0;
  }
  .key-field {
    position: relative;
    display: flex;
    align-items: center;
  }
  .key-field input {
    width: 100%;
    padding-right: 38px;
  }
  /* Read out or typed elsewhere: the whole key stays visible, Copy wraps below it on phones. */
  .key-row {
    flex-wrap: wrap;
  }
  .key-row .key-field {
    flex: 1 1 260px;
  }
  .copy {
    min-width: 86px;
    justify-content: center;
    flex: 0 0 auto;
  }
  .last {
    border: 0;
    padding-bottom: 0;
  }
  .share {
    margin: 10px 0 0;
  }
</style>
