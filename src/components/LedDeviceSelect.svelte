<script lang="ts">
  import { tr } from '../lib/i18n';
  import Icon from './Icon.svelte';
  import type { LedNetDeviceKind, LedNetDeviceOption } from '../lib/system';

  interface Props {
    value?: string;
    options?: LedNetDeviceOption[];
    disabled?: boolean;
    ariaLabel?: string;
    minWidth?: string;
  }

  let {
    value = $bindable(''),
    options = [],
    disabled = false,
    ariaLabel = 'Device',
    minWidth = '240px'
  }: Props = $props();

  let open = $state(false);
  let rootEl = $state<HTMLDivElement | null>(null);
  let customDraft = $state('');

  let matched = $derived(options.find((o) => o.value === value));

  function iconFor(kind?: LedNetDeviceKind): string {
    if (kind === 'bridge') return 'i-bridge';
    if (kind === 'switch' || kind === 'port' || kind === 'eth') return 'i-switch';
    if (kind === 'wifi') return 'i-ext';
    if (kind === 'vlan') return 'i-lan';
    return 'i-port';
  }

  function toggleOpen() {
    if (disabled) return;
    open = !open;
    if (open) customDraft = matched ? '' : value;
  }

  function selectValue(v: string) {
    value = v;
    customDraft = '';
    open = false;
  }

  function onCustomInput(e: Event) {
    customDraft = (e.currentTarget as HTMLInputElement).value;
    value = customDraft.trim();
  }

  function onCustomKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      value = customDraft.trim();
      open = false;
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      open = false;
    }
  }
</script>

<svelte:window
  onclick={(e) => {
    if (open && rootEl && !rootEl.contains(e.target as Node)) open = false;
  }}
  onkeydown={(e) => {
    if (e.key === 'Escape' && open) open = false;
  }}
/>

<div class="dev-dd" bind:this={rootEl} style="min-width:{minWidth}">
  <button
    type="button"
    class="dev-btn"
    {disabled}
    aria-label={ariaLabel}
    aria-haspopup="listbox"
    aria-expanded={open}
    onclick={toggleOpen}
  >
    <span class="dev-val">
      {#if !value}
        <em class="muted">{tr('ledDeviceSelect.unspecified', 'unspecified')}</em>
      {:else if matched}
        <span class="dev-ico"><Icon name={iconFor(matched.kind)} size={15} /></span>
        <span class="dev-lbl">{matched.label}</span>
      {:else}
        <span class="dev-ico"><Icon name="i-port" size={15} /></span>
        <span class="dev-lbl mono">{value}</span>
      {/if}
    </span>
    <span class="dev-caret" aria-hidden="true">▾</span>
  </button>

  {#if open}
    <div class="dev-pop" role="listbox" aria-label={ariaLabel}>
      <button
        type="button"
        role="option"
        aria-selected={value === ''}
        class="dev-opt"
        class:active={value === ''}
        onclick={() => selectValue('')}
      >
        <em class="muted">{tr('ledDeviceSelect.unspecified', 'unspecified')}</em>
      </button>

      {#each options as opt (opt.value)}
        <button
          type="button"
          role="option"
          aria-selected={value === opt.value}
          class="dev-opt"
          class:active={value === opt.value}
          onclick={() => selectValue(opt.value)}
        >
          <span class="dev-ico"><Icon name={iconFor(opt.kind)} size={15} /></span>
          <span class="dev-lbl">{opt.label}</span>
        </button>
      {/each}

      <div class="dev-custom">
        <input
          type="text"
          class="dev-custom-in"
          placeholder={tr('ledDeviceSelect.custom', '-- custom --')}
          value={customDraft}
          oninput={onCustomInput}
          onkeydown={onCustomKeydown}
          aria-label={tr('ledDeviceSelect.customNetworkDevice', 'Custom network device')}
        />
      </div>
    </div>
  {/if}
</div>

<style>
  .dev-dd { position: relative; max-width: 100%; }
  .dev-btn {
    width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: var(--panel); border: 1px solid var(--line); color: var(--ink);
    border-radius: 10px; padding: 9px 12px; font-size: 14px; font-family: inherit;
    cursor: pointer; text-align: left;
  }
  .dev-btn:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .dev-btn:disabled { background: var(--panel-2); color: var(--muted); cursor: not-allowed; opacity: .75; }
  .dev-val { display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden; }
  .dev-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dev-ico { display: inline-flex; align-items: center; flex-shrink: 0; color: var(--muted); }
  .dev-caret { flex-shrink: 0; color: var(--muted); font-size: 12px; }
  .muted { color: var(--muted); font-style: italic; }
  .dev-pop {
    position: absolute; top: calc(100% + 4px); left: 0; min-width: 100%; width: max-content; max-width: min(440px, 92vw); z-index: 45;
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    box-shadow: var(--shadow); padding: 4px; max-height: 310px; overflow-y: auto;
    display: grid; gap: 1px;
  }
  .dev-opt {
    width: 100%; display: flex; align-items: center; gap: 8px; padding: 7px 9px; border: 0;
    border-bottom: 1px solid color-mix(in srgb, var(--line) 45%, transparent);
    border-radius: 6px; background: transparent; color: var(--ink);
    font-size: 13.5px; font-family: inherit; text-align: left; cursor: pointer;
  }
  .dev-opt:hover { background: var(--hover-bg); color: var(--hover-ink); }
  .dev-opt.active { background: var(--accent-soft); color: var(--ink); font-weight: 500; }
  .dev-opt.active .dev-ico { color: var(--accent); }
  .dev-opt .muted { font-style: italic; }
  .dev-custom { padding: 6px 4px 2px; border-top: 1px solid var(--line); margin-top: 3px; }
  .dev-custom-in {
    width: 100%; padding: 6px 9px; font-size: 13px; border-radius: 7px;
    border: 1px solid var(--line); background: var(--panel-2); color: var(--ink); font-family: inherit;
  }
  .dev-custom-in:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
</style>
