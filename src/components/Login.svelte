<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onMount, onDestroy, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import Notice from './Notice.svelte';
  import { login, UbusError } from '../lib/ubus';
  import { get } from 'svelte/store';
  import { signInNotice, theme, toggleTheme } from '../lib/stores';
  import { httpsUrl, isPlainHttp } from '../lib/plainHttp';
  import { clearLoginBackoff, readBackoff, recordLoginFailure, remainingSeconds } from '../lib/loginBackoff';

  const version = __APP_VERSION__;
  const plainHttp = isPlainHttp();

  let username = $state('root');
  let password = $state('');
  let error = $state(get(signInNotice));
  let busy = $state(false);
  let showPw = $state(false);
  let pwEl = $state<HTMLInputElement>();
  let formEl = $state<HTMLFormElement>();
  let waitSec = $state(0);
  let waitTimer: ReturnType<typeof setInterval> | null = null;

  function stopWaitTimer() {
    if (waitTimer) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  }

  function syncBackoff() {
    const st = readBackoff();
    waitSec = remainingSeconds(st);
    stopWaitTimer();
    if (waitSec > 0) {
      waitTimer = setInterval(() => {
        waitSec = remainingSeconds(readBackoff());
        if (waitSec <= 0) stopWaitTimer();
      }, 500);
    }
  }

  async function submit(e?: Event) {
    e?.preventDefault();
    if (busy || waitSec > 0) return;
    busy = true;
    error = '';
    try {
      await login(username.trim() || 'root', password);
      clearLoginBackoff();
      waitSec = 0;
      stopWaitTimer();
    } catch (err) {
      if (err instanceof UbusError && err.code === 6) {
        recordLoginFailure();
        syncBackoff();
        error = tr('login.wrongUsernameOrPassword', 'Wrong username or password.');
      } else {
        error = tr('login.couldNotReachTheRouter', 'Could not reach the router. Check the connection and try again.');
      }
    } finally {
      busy = false;
    }
  }

  async function toggleShowPw() {
    showPw = !showPw;
    await tick();
    pwEl?.focus({ preventScroll: true });
  }

  function onGlobalKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const t = e.target as HTMLElement | null;
    if (!t) return;
    // Native <form onsubmit> already handles Enter inside text/password inputs and submit buttons.
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'A') return;
    // Allow Enter to submit from empty body/wrapper or the password-visibility toggle,
    // without hijacking unrelated buttons like the theme toggle.
    if (t.tagName === 'BUTTON' && !t.classList.contains('field-btn') && t.getAttribute('type') !== 'submit') return;
    if (t === document.body || t === document.documentElement || formEl?.contains(t) || t.closest('.auth-main')) {
      e.preventDefault();
      void submit();
    }
  }

  onMount(() => {
    syncBackoff();
    window.addEventListener('keydown', onGlobalKey);
    void tick().then(() => pwEl?.focus({ preventScroll: true }));
    return () => {
      stopWaitTimer();
      window.removeEventListener('keydown', onGlobalKey);
    };
  });

  onDestroy(() => {
    stopWaitTimer();
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onGlobalKey);
  });
</script>

<div class="auth">
  <!-- Brand / value panel (hidden on small screens) -->
  <aside class="auth-hero" aria-hidden="true">
    <div class="auth-hero-glow"></div>
    <div class="auth-hero-body">
      <div class="auth-brand">
        <span class="logo"><Icon name="i-flux" size={28} /></span>
        <span class="auth-brand-txt">
          <b>{tr('login.flux', 'Flux')}</b>
          <small>{tr('login.openwrtUi', 'OpenWrt UI')}</small>
        </span>
      </div>
      <h2>{tr('login.yourRouter', 'Your router,')}<br />{tr('login.simplified', 'simplified.')}</h2>
      <p>{tr('login.fullOpenwrtControlInA', 'Full OpenWrt control in a clean, fast interface built for everyday use.')}</p>
      <ul class="auth-points">
        <li>
          <span class="nav-ic auth-point-ic tone-indigo" aria-hidden="true"><Icon name="i-user" size={16} /></span>
          <span>{tr('login.signsInWithYourExisting', 'Signs in with your existing router account')}</span>
        </li>
        <li>
          <span class="nav-ic auth-point-ic tone-warn" aria-hidden="true"><Icon name="i-shield" size={16} /></span>
          <span>{tr('login.runsOnYourRouter', 'Runs on your router: no cloud account needed')}</span>
        </li>
        <li>
          <span class="nav-ic auth-point-ic tone-orange" aria-hidden="true"><Icon name="i-beacon" size={16} /></span>
          <span>{tr('login.manageAllAccessPoints', 'Manage all your access points from one place')}</span>
        </li>
        <li>
          <span class="nav-ic auth-point-ic tone-good" aria-hidden="true"><Icon name="i-undo" size={16} /></span>
          <span>{tr('login.riskyChangesUndo', 'Risky changes undo themselves if you lose access')}</span>
        </li>
      </ul>
      <div class="auth-pills">
        <span>{tr('login.wiFiMesh', 'Wi-Fi & Mesh')}</span>
        <span>{tr('login.parentalControls', 'Parental Controls')}</span>
        <span>{tr('login.networkDoctor', 'Network Doctor')}</span>
        <span>{tr('login.usageHistory', 'Usage History')}</span>
        <span>{tr('login.vpn', 'VPN')}</span>
      </div>
    </div>
  </aside>

  <!-- Sign-in form -->
  <main class="auth-main">
    <button
      class="auth-theme"
      type="button"
      onclick={toggleTheme}
      aria-label={$theme === 'dark' ? tr('login.switchToLightTheme', 'Switch to light theme') : tr('login.switchToDarkTheme', 'Switch to dark theme')}
    >
      <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} size={17} />
    </button>

    <form bind:this={formEl} class="auth-card" onsubmit={submit} novalidate>
      <div class="auth-card-head">
        <span class="logo logo-lg"><Icon name="i-flux" size={34} /></span>
        <div class="auth-mobile-brand">{tr('login.fluxOpenwrtUi', 'Flux · OpenWrt UI')}</div>
        <h1>{tr('common.signIn', 'Sign in')}</h1>
        <p>{tr('login.useYourRouterSAdmin', 'Use your router\'s admin credentials to continue.')}</p>
      </div>

      {#if error || waitSec > 0}
        <!-- The alert is announced once; the ticking countdown is visual only (it would re-announce every second). -->
        <div class="login-err" role="alert">
          {error || tr('login.tooManyAttempts', 'Too many failed attempts.')}
          {#if waitSec > 0}
            <span aria-hidden="true">{tr('login.retryIn', 'Try again in {sec}s.', { sec: waitSec })}</span>
            <span class="sr-only">{tr('login.retrySoon', 'Sign in is paused for a few seconds.')}</span>
          {/if}
        </div>
      {/if}

      <label for="u">{tr('common.username', 'Username')}</label>
      <div class="field">
        <Icon name="i-user" size={17} />
        <input
          id="u"
          type="text"
          bind:value={username}
          autocomplete="username"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
        />
      </div>

      <label for="p">{tr('common.password', 'Password')}</label>
      <div class="field">
        <Icon name="i-lock" size={17} />
        {#if showPw}
          <input
            id="p"
            bind:this={pwEl}
            type="text"
            bind:value={password}
            autocomplete="current-password"
            aria-describedby="p-hint"
          />
        {:else}
          <input
            id="p"
            bind:this={pwEl}
            type="password"
            bind:value={password}
            autocomplete="current-password"
            aria-describedby="p-hint"
          />
        {/if}
        <button
          class="field-btn"
          type="button"
          onclick={toggleShowPw}
          aria-label={showPw ? tr('login.hidePassword', 'Hide password') : tr('login.showPassword', 'Show password')}
          aria-pressed={showPw}
          tabindex="-1"
        >
          <Icon name={showPw ? 'i-eye-off' : 'i-eye'} size={17} />
        </button>
      </div>
      <p class="hint auth-hint" id="p-hint">{tr('login.leaveEmptyIfNoPassword', 'Leave empty if no password is set')}</p>

      <button class="btn primary auth-submit" type="submit" disabled={busy || waitSec > 0}>
        {#if busy}
          <span class="spin" aria-hidden="true"></span> {tr('common.signingIn', 'Signing in…')}
        {:else if waitSec > 0}
          {tr('login.waitButton', 'Wait {sec}s', { sec: waitSec })}
        {:else}
          {tr('common.signIn', 'Sign in')}
        {/if}
      </button>

      {#if plainHttp}
        <div class="auth-http">
          <Notice role="note">
            {tr('login.notEncrypted', 'This page is not encrypted: others on this network could read your password.')}
            {#snippet action()}<a class="btn sm" href={httpsUrl()}>{tr('login.openHttps', 'Try HTTPS')}</a>{/snippet}
          </Notice>
        </div>
      {/if}
      <p class="auth-foot">
        <span class="auth-enter">{tr('common.press', 'Press')} <kbd>{tr('login.enter', 'Enter')}</kbd> {tr('login.toSignIn', 'to sign in')} ·</span>
        {tr('login.fluxVersion', 'Flux {version}', { version })}
      </p>
    </form>
  </main>
</div>
