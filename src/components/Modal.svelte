<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { onDestroy, tick, untrack, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { closing, portal } from '../lib/uiMotion';

  // Reusable accessible confirmation modal (replaces native browser confirm()).
  interface Props {
    open?: boolean;
    title?: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
    busy?: boolean;
    confirmDisabled?: boolean;
    /** Optional phrase the user must type to enable Confirm (e.g. "RESET"). */
    requireText?: string;
    onConfirm?: () => void | Promise<void>;
    onCancel?: () => void;
    children?: Snippet;
    actions?: Snippet;
  }

  let {
    open = false,
    title = 'Confirm action',
    message = '',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    danger = false,
    busy = false,
    confirmDisabled = false,
    requireText = '',
    onConfirm = () => {},
    onCancel = () => {},
    children,
    actions
  }: Props = $props();

  let typed = $state('');
  let dlg = $state<HTMLDivElement>();
  let wasOpen = false;


  function onOpenChange(isOpen: boolean) {
    if (!isOpen || wasOpen) {
      wasOpen = isOpen;
      return;
    }
    wasOpen = true;
    void tick().then(() => {
      if (!dlg) return;
      const target =
        dlg.querySelector<HTMLElement>('#mdl-req, input:not([disabled]):not([type="hidden"]):not([type="checkbox"]), select:not([disabled]), textarea:not([disabled])') ||
        dlg.querySelector<HTMLElement>(danger ? 'button:first-of-type' : 'button.primary, button.danger');
      target?.focus({ preventScroll: true });
    });
  }

  function onKey(e: KeyboardEvent) {
    if (!open || e.isComposing) return;
    if (e.key === 'Escape' && !busy) {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && canConfirm) {
      const t = e.target as HTMLElement | null;
      if (t && dlg?.contains(t) && t.tagName === 'INPUT' && t.getAttribute('type') !== 'checkbox') {
        e.preventDefault();
        void onConfirm();
      }
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  });
  $effect.pre(() => {
    if (!open) typed = '';
  });
  let canConfirm = $derived(!busy && !confirmDisabled && (!requireText || typed.trim() === requireText));
  $effect.pre(() => {
    const isOpen = open;
    untrack(() => onOpenChange(isOpen));
  });
</script>

{#if open}
  <div
    class="overlay"
    role="presentation"
    use:portal
    use:closing
    onclick={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}
  >
    <div
      bind:this={dlg}
      class="dlg"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mdl-title"
      use:dialogFocus
    >
      <div class="mdl-head">
        <span class="hcard-ic {danger ? 'tone-crit' : ''}" aria-hidden="true"><Icon name={danger ? 'i-warn' : 'i-info'} size={18} /></span>
        <h3 id="mdl-title">{title}</h3>
      </div>
      {#if message}<p>{message}</p>{/if}
      {@render children?.()}
      {#if requireText}
        <div class="req-box">
          <label for="mdl-req">{tr('modal.type', 'Type')} <b class="mono">{requireText}</b> {tr('modal.toContinue', 'to continue:')}</label>
          <input id="mdl-req" type="text" class="mono" bind:value={typed} placeholder={requireText} autocomplete="off" spellcheck="false" />
        </div>
      {/if}
      <div class="row">
        {#if actions}{@render actions()}{:else}
          <button class="btn" type="button" onclick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button
            class="btn {danger ? 'danger' : 'primary'}"
            type="button"
            onclick={onConfirm}
            disabled={!canConfirm}
          >{busy ? tr('modal.working', 'Working…') : confirmLabel}</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .dlg { width: min(460px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: 0 30px 80px -20px rgba(0,0,0,.45); }
  .mdl-head { display: flex; align-items: center; gap: 11px; margin-bottom: 10px; }
  .mdl-head .hcard-ic { width: 32px; height: 32px; border-radius: 9px; flex-shrink: 0; }
  .dlg h3 { margin: 0; font-size: 17.5px; }
  .dlg p { margin: 0 0 16px; color: var(--ink-dim); font-size: 14px; line-height: 1.55; }
  .req-box { margin: 0 0 16px; display: grid; gap: 6px; font-size: 13.5px; color: var(--ink-dim); }
  .row { display: flex; gap: 10px; justify-content: flex-end; margin-top: 12px; flex-wrap: wrap; }
  @media (max-width: 520px) {
    .dlg { padding: 18px; }
    /* Two equal buttons; one below the other when a label needs more than half. */
    .row > :global(.btn) { flex: 1 1 calc(50% - 5px); min-width: max-content; }
  }
</style>
