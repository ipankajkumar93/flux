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
  <p class="hint u-m-0-0-12">
    {tr('beaconSignInModal.intro', 'Sign in to the Beacons you are not signed in to yet, so they can be updated too. The password stays in this browser only.')}
  </p>
  <!-- Same form layout as the other in-app sign-in dialogs (HealthSignInModal); .field is the login screen's icon input. -->
  <div class="bs-form">
    <div>
      <label class="hint bs-label" for="sw-signin-user">{tr('common.username', 'Username')}</label>
      <input id="sw-signin-user" type="text" bind:value={user} class="u-w-100p" autocomplete="username" />
    </div>
    <div>
      <label class="hint bs-label" for="sw-signin-pass">{tr('common.password', 'Password')}</label>
      <PasswordInput
        id="sw-signin-pass"
        bind:value={pass}
        placeholder={tr('common.routerPassword', 'Router password')}
        style="width:100%"
        autocomplete="current-password"
      />
    </div>
  </div>
  {#if error}
    <p class="hint u-c-crit-text u-m-10-0-0" role="alert">{error}</p>
  {/if}
  {#snippet actions()}
    <div class="bs-actions" class:has-skip={canSkip}>
      {#if canSkip}
        <button class="btn bs-skip" type="button" disabled={busy} onclick={() => onSubmit(true)}>
          {tr('beaconSignInModal.skipAndUpdateRest', 'Skip these & update the rest')}
        </button>
      {/if}
      <button class="btn" type="button" disabled={busy} onclick={onCancel}>{tr('common.cancel', 'Cancel')}</button>
      <button class="btn primary" type="button" disabled={busy || !user.trim()} onclick={() => onSubmit(false)}>
        {busy ? tr('common.signingIn', 'Signing in…') : tr('beaconSignInModal.signInContinue', 'Sign in & Continue')}
      </button>
    </div>
  {/snippet}
</Modal>

<style>
  .bs-form{display:grid;gap:12px}
  .bs-label{display:block;margin-bottom:4px}
  /* Spans Modal's action row (a 2-column grid below 520px, whose span rule only reaches Modal's own children). */
  .bs-actions{grid-column:1 / -1;display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;width:100%}
  /* Three buttons never fit one row of this dialog: with Skip, it takes a full row and Cancel + the main action
     share the row below (as Modal's own narrow layout), at every width. */
  .bs-actions.has-skip{display:grid;grid-template-columns:1fr 1fr}
  .bs-skip{grid-column:1 / -1}
  @media (max-width:520px){
    .bs-actions{display:grid;grid-template-columns:1fr 1fr}
    /* 320px: a label may take two lines instead of touching the button edges. */
    .bs-actions > .btn{white-space:normal;height:auto;min-height:44px;line-height:1.25}
  }
</style>
