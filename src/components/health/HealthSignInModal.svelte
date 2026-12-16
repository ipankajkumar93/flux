<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Sign in to every beacon that is not signed in yet, optionally followed by Fix All.
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    open: boolean;
    fixAfter: boolean;
    busy: boolean;
    remaining: number;
    canSkip: boolean;
    user: string;
    pass: string;
    onCancel: () => void;
    onSkip: () => void;
    onSubmit: () => void;
  }
  let {
    open,
    fixAfter,
    busy,
    remaining,
    canSkip,
    user = $bindable(),
    pass = $bindable(),
    onCancel,
    onSkip,
    onSubmit
  }: Props = $props();
</script>

<Modal
  {open}
  title={fixAfter ? tr('healthSignInModal.signInToAllBeacons2', 'Sign in to all beacons before Fix All') : tr('healthSignInModal.signInToAllBeacons', 'Sign in to all beacons')}
  {busy}
  onCancel={() => {
    if (!busy) onCancel();
  }}
>
  <p class="hint" style="margin:0 0 12px">
    {tr('healthSignInModal.enterCredentialsSharedByYour', 'Enter credentials shared by your beacons ({remaining} remaining). Any beacon with a different password will be marked', { remaining })}
    <b>{tr('healthSignInModal.signInFailed', 'Sign in failed')}</b> {tr('healthSignInModal.cleanlyAndSkipped', 'cleanly and skipped.')}
  </p>
  <div style="display:grid;gap:12px">
    <div>
      <label class="hint" for="ch-signin-user" style="display:block;margin-bottom:4px">{tr('common.username', 'Username')}</label>
      <input id="ch-signin-user" type="text" bind:value={user} style="width:100%" autocomplete="username" />
    </div>
    <div>
      <label class="hint" for="ch-signin-pass" style="display:block;margin-bottom:4px">{tr('common.password', 'Password')}</label>
      <PasswordInput
        id="ch-signin-pass"
        bind:value={pass}
        placeholder={tr('healthSignInModal.beaconPassword', 'Beacon password')}
        style="width:100%"
        autocomplete="current-password"
      />
    </div>
  </div>
  <div slot="actions" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;width:100%">
    {#if fixAfter && canSkip}
      <button class="btn sm" type="button" disabled={busy} onclick={onSkip}>
        {tr('healthSignInModal.skipUnsignedInFixSigned', 'Skip unsigned-in & Fix Signed-In')}
      </button>
    {/if}
    <button class="btn" type="button" disabled={busy} onclick={onCancel}>{tr('common.cancel', 'Cancel')}</button>
    <button class="btn primary" type="button" disabled={busy || !user.trim() || !pass} onclick={onSubmit}>
      {busy ? tr('common.signingIn', 'Signing in…') : fixAfter ? tr('healthSignInModal.signInFixAll', 'Sign In & Fix All') : tr('healthSignInModal.signInAll', 'Sign In All')}
    </button>
  </div>
</Modal>
