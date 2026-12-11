<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { login, UbusError } from '../lib/ubus';
  import { theme, toggleTheme } from '../lib/stores';

  const version = __APP_VERSION__;

  let username = 'root';
  let password = '';
  let error = '';
  let busy = false;
  let showPw = false;
  let pwEl: HTMLInputElement | undefined;
  let formEl: HTMLFormElement | undefined;

  async function submit(e?: Event) {
    e?.preventDefault();
    if (busy) return;
    busy = true;
    error = '';
    try {
      await login(username.trim() || 'root', password);
    } catch (err) {
      if (err instanceof UbusError && err.code === 6) error = 'Wrong username or password.';
      else error = 'Could not reach the router. Check the connection and try again.';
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
    // Native <form on:submit> already handles Enter inside text/password inputs and submit buttons.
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
    window.addEventListener('keydown', onGlobalKey);
    void tick().then(() => pwEl?.focus({ preventScroll: true }));
    return () => window.removeEventListener('keydown', onGlobalKey);
  });

  onDestroy(() => {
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
          <b>Flux</b>
          <small>OpenWrt UI</small>
        </span>
      </div>
      <h2>Your router,<br />simplified.</h2>
      <p>Full OpenWrt control in a clean, fast interface built for everyday use.</p>
      <ul class="auth-points">
        <li>
          <span class="auth-point-ic" aria-hidden="true"><Icon name="i-shield" size={16} /></span>
          <span>Signs in with your existing router account</span>
        </li>
        <li>
          <span class="auth-point-ic" aria-hidden="true"><Icon name="i-lock" size={16} /></span>
          <span>Runs entirely on-device — nothing leaves your LAN</span>
        </li>
        <li>
          <span class="auth-point-ic" aria-hidden="true"><Icon name="i-beacon" size={16} /></span>
          <span><b>Beacons:</b> Entire AP fleet control from your Gateway</span>
        </li>
        <li>
          <span class="auth-point-ic" aria-hidden="true"><Icon name="i-check" size={16} /></span>
          <span>Full rollback safety; LuCI stays untouched</span>
        </li>
      </ul>
      <div class="auth-pills">
        <span>Beacons Fleet</span>
        <span>Wi-Fi &amp; Mesh</span>
        <span>Segments</span>
        <span>Firewall</span>
        <span>QoS</span>
      </div>
    </div>
  </aside>

  <!-- Sign-in form -->
  <main class="auth-main">
    <button
      class="auth-theme"
      type="button"
      on:click={toggleTheme}
      aria-label={$theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} size={17} />
    </button>

    <form bind:this={formEl} class="auth-card" on:submit|preventDefault={submit} novalidate>
      <div class="auth-card-head">
        <span class="logo logo-lg"><Icon name="i-flux" size={34} /></span>
        <div class="auth-mobile-brand">Flux · OpenWrt UI</div>
        <h1>Sign in</h1>
        <p>Use your router's admin credentials to continue.</p>
      </div>

      {#if error}
        <div class="login-err" role="alert">{error}</div>
      {/if}

      <label for="u">Username</label>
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

      <label for="p">Password</label>
      <div class="field">
        <Icon name="i-lock" size={17} />
        {#if showPw}
          <input
            id="p"
            bind:this={pwEl}
            type="text"
            bind:value={password}
            autocomplete="current-password"
            placeholder="Leave empty if no password is set"
          />
        {:else}
          <input
            id="p"
            bind:this={pwEl}
            type="password"
            bind:value={password}
            autocomplete="current-password"
            placeholder="Leave empty if no password is set"
          />
        {/if}
        <button
          class="field-btn"
          type="button"
          on:click={toggleShowPw}
          aria-label={showPw ? 'Hide password' : 'Show password'}
          aria-pressed={showPw}
          tabindex="-1"
        >
          <Icon name={showPw ? 'i-eye-off' : 'i-eye'} size={17} />
        </button>
      </div>

      <button class="btn primary auth-submit" type="submit" disabled={busy}>
        {#if busy}
          <span class="spin" aria-hidden="true"></span> Signing in…
        {:else}
          Sign in
        {/if}
      </button>

      <p class="auth-foot">Press <kbd>Enter</kbd> to sign in · Flux {version}</p>
    </form>
  </main>
</div>
