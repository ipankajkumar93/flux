<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onMount, tick } from 'svelte';
  import type { HTMLInputAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';
  import { inspectPassword } from '../lib/validate';

  let {
    value = $bindable(''),
    id = undefined,
    placeholder = 'Minimum 12 characters',
    disabled = false,
    autocomplete = undefined,
    style = undefined,
    policy = false,
    maxLen = 63,
    autofocus = false,
    onkeydown = undefined,
    oninput = undefined,
  }: {
    value?: string;
    id?: string;
    placeholder?: string;
    disabled?: boolean;
    autocomplete?: HTMLInputAttributes['autocomplete'];
    style?: string;
    policy?: boolean;
    maxLen?: number;
    autofocus?: boolean;
    onkeydown?: (e: KeyboardEvent) => void;
    oninput?: (value: string) => void;
  } = $props();

  let shown = $state(false);
  let focused = $state(false);
  let inputEl: HTMLInputElement | undefined = $state();

  export function focus() {
    inputEl?.focus({ preventScroll: true });
  }

  onMount(() => {
    if (autofocus && !disabled) {
      void tick().then(() => inputEl?.focus({ preventScroll: true }));
    }
  });

  async function toggleShown() {
    shown = !shown;
    await tick();
    inputEl?.focus({ preventScroll: true });
  }

  const check = $derived(policy && value.length > 0 ? inspectPassword(value, { maxLen }) : null);
  const showHint = $derived(Boolean(policy && !disabled && focused && check && !check.valid));
  const hintText = $derived(check?.disallowedHint || check?.problem || '');
</script>

<span class="pw-outer" {style}>
  <span class="pw-wrap" class:invalid={Boolean(check && !check.valid)}>
    {#if shown}
      <input
        {id}
        bind:this={inputEl}
        type="text"
        bind:value
        {placeholder}
        {disabled}
        {autocomplete}
        {onkeydown}
        onfocus={() => { focused = true; }}
        onblur={() => { focused = false; }}
        oninput={() => oninput?.(value)}
      />
    {:else}
      <input
        {id}
        bind:this={inputEl}
        type="password"
        bind:value
        {placeholder}
        {disabled}
        {autocomplete}
        {onkeydown}
        onfocus={() => { focused = true; }}
        onblur={() => { focused = false; }}
        oninput={() => oninput?.(value)}
      />
    {/if}
    <!-- HW-49: a locked field (e.g. the Gateway's Wi-Fi key on an Adopted AP) can still be viewed; viewing writes nothing. -->
    <button
      type="button"
      class="field-btn"
      tabindex="-1"
      disabled={disabled && !value}
      aria-label={shown ? tr('passwordInput.hidePassword', 'Hide password') : tr('passwordInput.showPassword', 'Show password')}
      title={shown ? tr('passwordInput.hidePassword', 'Hide password') : tr('passwordInput.showPassword', 'Show password')}
      onclick={toggleShown}
    >
      <Icon name={shown ? 'i-eye-off' : 'i-eye'} size={17} />
    </button>
  </span>
  {#if showHint}
    <span class="pw-hint err" role="status">{hintText}</span>
  {/if}
</span>

<style>
  .pw-outer {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    align-items: stretch;
    max-width: 100%;
  }

  .pw-wrap {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
  }

  .pw-wrap input {
    width: 100%;
    min-width: 0;
    padding-right: 40px;
  }

  .pw-wrap.invalid input {
    border-color: var(--crit);
  }

  .pw-hint {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 60;
    min-width: 100%;
    width: max(100%, min(320px, calc(100vw - 48px)));
    max-width: min(360px, calc(100vw - 40px));
    padding: 8px 11px;
    border-radius: 10px;
    background: var(--panel);
    border: 1px solid color-mix(in srgb, var(--crit) 45%, var(--line));
    box-shadow: var(--shadow);
    font-size: 12px;
    line-height: 1.45;
    color: var(--crit-text);
    white-space: normal;
    pointer-events: none;
    --in-move: 0 4px; --in-scale: 1;
    animation: flux-in var(--move-fast) var(--ease-out);
  }
</style>
