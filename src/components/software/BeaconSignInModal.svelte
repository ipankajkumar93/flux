<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Sign in to nodes before a fleet update; optionally skip them and update only the reachable routers.
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    open: boolean;
    user: string;
    pass: string;
    busy: boolean;
    error: string;
    canSkip: boolean;
    onCancel: () => void;
    onSubmit: (skipUnsigned: boolean) => void;
  }
  let { open, user = $bindable(), pass = $bindable(), busy, error, canSkip, onCancel, onSubmit }: Props = $props();
</script>

<Modal {open} title={tr('beaconSignInModal.signInToBeacons', 'Sign in to Beacons')} {busy} {onCancel} onConfirm={() => onSubmit(false)}>
  <p class="hint" style="margin:0 0 12px">
    {tr('beaconSignInModal.enterTheOpenwrtPasswordFor', 'Enter the OpenWrt password for the unsigned-in beacon(s) before updating. Credentials stay in browser memory only.')}
  </p>
  <div class="field">
    <label for="sw-signin-user">{tr('common.username', 'Username')}</label>
    <input id="sw-signin-user" type="text" bind:value={user} autocomplete="username" />
  </div>
  <div class="field">
    <label for="sw-signin-pass">{tr('common.password', 'Password')}</label>
    <PasswordInput id="sw-signin-pass" bind:value={pass} placeholder={tr('common.routerPassword', 'Router password')} />
  </div>
  {#if error}
    <p class="hint" style="color:var(--crit-text);margin:6px 0 0">{error}</p>
  {/if}
  <svelte:fragment slot="actions">
    <button class="btn" type="button" disabled={busy} onclick={onCancel}> {tr('common.cancel', 'Cancel')} </button>
    {#if canSkip}
      <button class="btn" type="button" disabled={busy} onclick={() => onSubmit(true)}>
        {tr('beaconSignInModal.skipUnsignedInUpdateReachable', 'Skip unsigned-in & Update Reachable')}
      </button>
    {/if}
    <button class="btn primary" type="button" disabled={busy} onclick={() => onSubmit(false)}>
      {busy ? tr('common.signingIn', 'Signing in…') : tr('beaconSignInModal.signInContinue', 'Sign in & Continue')}
    </button>
  </svelte:fragment>
</Modal>
