<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import { tick, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import PasswordInput from './PasswordInput.svelte';
  import { reloginRequired, session } from '../lib/stores';
  import { login, logout, UbusError } from '../lib/ubus';

  let username = $state($session.username || 'root');
  let password = $state('');
  let error = $state('');
  let busy = $state(false);
  let pwComp = $state<PasswordInput>();
  let wasOpen = false;

  function onRequiredChange(required: boolean) {
    if (!required || wasOpen) {
      wasOpen = required;
      return;
    }
    wasOpen = true;
    if ($session.username) username = $session.username;
    void tick().then(() => pwComp?.focus());
  }

  async function submit(e?: Event) {
    e?.preventDefault();
    if (busy) return;
    busy = true;
    error = '';
    try {
      await login(username.trim() || 'root', password);
      password = '';
    } catch (err) {
      if (err instanceof UbusError && err.code === 6) error = tr('reloginModal.wrongUsernameOrPassword', 'Wrong username or password.');
      else error = tr('reloginModal.couldNotReachTheRouter', 'Could not reach the router. Check your connection.');
    } finally {
      busy = false;
    }
  }
  $effect.pre(() => {
    const required = $reloginRequired;
    untrack(() => onRequiredChange(required));
  });
</script>

{#if $reloginRequired}
  <div class="overlay rl-overlay" use:closing>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="rl-title" use:dialogFocus>
      <form onsubmit={submit}>
        <div class="rl-head">
          <span class="devicon"><Icon name="i-lock" size={22} /></span>
          <div>
            <h3 id="rl-title">{tr('reloginModal.sessionExpired', 'Session expired')}</h3>
            <p class="hint u-m-2-0-0">{tr('reloginModal.signBackInToKeep', 'Sign back in to keep working — your unsaved edits on screen are preserved.')}</p>
          </div>
        </div>

        {#if error}<div class="login-err" role="alert">{error}</div>{/if}

        <label class="rl-lbl" for="rl-u">{tr('common.username', 'Username')}</label>
        <input id="rl-u" type="text" bind:value={username} autocomplete="username" class="u-w-100p u-mb-12" />

        <label class="rl-lbl" for="rl-p">{tr('common.password', 'Password')}</label>
        <PasswordInput bind:this={pwComp} id="rl-p" bind:value={password} autocomplete="current-password" placeholder={tr('reloginModal.leaveEmptyIfNoPassword', 'Leave empty if no password is set')} style="width:100%;margin-bottom:18px" />

        <div class="row">
          <button class="btn" type="button" onclick={logout} disabled={busy}>{tr('reloginModal.signOut', 'Sign out')}</button>
          <button class="btn primary" type="submit" disabled={busy}>{busy ? tr('common.signingIn', 'Signing in…') : tr('reloginModal.resumeSession', 'Resume session')}</button>
        </div>
      </form>
    </div>
  </div>
{/if}

<style>
  /* Above every other dialog (unsaved-changes prompt, wizards): nothing else works until the session is back. */
  .rl-overlay { z-index: 130; }
  .dlg { width: min(420px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: 0 30px 80px -20px rgba(0,0,0,.5); }
  .rl-head { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; }
  .rl-head h3 { margin: 0; font-size: 18px; }
  .rl-lbl { display: block; font-size: 13px; font-weight: 600; color: var(--ink-dim); margin-bottom: 6px; }
  .row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
  @media (max-width: 520px) {
    .dlg { padding: 18px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; }
  }
</style>
