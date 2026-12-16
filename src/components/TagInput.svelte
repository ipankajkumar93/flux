<script lang="ts">
  import { tr } from '../lib/i18n';
  // Multi-value chip input: accepts Enter, comma, semicolon, space, or paste of delimited values.
  interface Props {
    value?: string;
    sep?: string;
    placeholder?: string;
    hint?: string;
    mono?: boolean;
    disabled?: boolean;
    compact?: boolean;
    validate?: (item: string) => boolean;
  }

  let {
    value = $bindable(''),
    sep = ' ',
    placeholder = 'Type value and press Enter or comma…',
    hint = 'Press Enter, comma, or space to add multiple values',
    mono = true,
    disabled = false,
    compact = false,
    validate
  }: Props = $props();

  let draft = $state('');

  const items = $derived(
    String(value || '')
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );

  function commitTokens(raw: string) {
    const parts = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...items];
    for (const p of parts) {
      if (!next.includes(p)) next.push(p);
    }
    value = next.join(sep);
  }

  function removeAt(idx: number) {
    if (disabled) return;
    const next = items.filter((_, i) => i !== idx);
    value = next.join(sep);
  }

  function onInput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const v = el.value;
    if (/[\s,;]$/.test(v)) {
      commitTokens(v);
      draft = '';
    } else {
      draft = v;
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      if (draft.trim()) {
        e.preventDefault();
        commitTokens(draft);
        draft = '';
      } else if (e.key === ',' || e.key === ';') {
        e.preventDefault();
      }
    } else if (e.key === 'Backspace' && !draft && items.length) {
      removeAt(items.length - 1);
    }
  }

  function onPaste(e: ClipboardEvent) {
    const txt = e.clipboardData?.getData('text') ?? '';
    if (/[\s,;]/.test(txt)) {
      e.preventDefault();
      commitTokens(draft + ' ' + txt);
      draft = '';
    }
  }

  function onBlur() {
    if (draft.trim()) {
      commitTokens(draft);
      draft = '';
    }
  }
</script>

<div class="ti-wrap" class:compact>
  <div class="ti-box" class:disabled>
    {#each items as item, idx (idx)}
      {@const valid = validate ? validate(item) : true}
      <span class="ti-chip" class:mono class:bad={!valid} title={valid ? item : `Invalid entry: ${item}`}>
        <span>{item}</span>
        {#if !disabled}
          <button type="button" class="ti-x" aria-label={`Remove ${item}`} onclick={() => removeAt(idx)}>×</button>
        {/if}
      </span>
    {/each}
    <input
      type="text"
      class="ti-in"
      class:mono
      {disabled}
      value={draft}
      placeholder={items.length ? tr('tagInput.addAnother', 'Add another…') : placeholder}
      spellcheck="false"
      autocomplete="off"
      oninput={onInput}
      onkeydown={onKeydown}
      onpaste={onPaste}
      onblur={onBlur}
    />
  </div>
  {#if hint && !compact}
    <div class="ti-hint">{hint}</div>
  {/if}
</div>

<style>
  .ti-wrap { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: min(260px, 100%); }
  .ti-wrap.compact { min-width: 150px; }
  .ti-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    padding: 6px 9px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 10px;
    transition: .15s;
  }
  .ti-wrap.compact .ti-box { padding: 4px 7px; border-radius: 8px; }
  .ti-box:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .ti-box.disabled { opacity: .65; pointer-events: none; }
  .ti-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 13px;
    background: var(--accent-soft);
    color: var(--accent-deep);
    border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
    max-width: 100%;
    word-break: break-all;
  }
  :global(:root[data-theme="dark"]) .ti-chip { color: var(--accent-text-soft); }
  .ti-chip.bad {
    background: rgba(220, 38, 38, .12);
    color: var(--crit-text);
    border-color: color-mix(in srgb, var(--crit) 45%, transparent);
  }
  .ti-x {
    background: none;
    border: 0;
    color: inherit;
    opacity: .75;
    cursor: pointer;
    padding: 0 1px;
    font-size: 14px;
    line-height: 1;
  }
  .ti-x:hover { opacity: 1; }
  .ti-in {
    border: 0 !important;
    box-shadow: none !important;
    background: transparent !important;
    padding: 3px 2px !important;
    flex: 1;
    min-width: 110px;
    font-size: 14px;
    color: var(--ink);
  }
  .ti-wrap.compact .ti-in { min-width: 80px; font-size: 13.5px; }
  .ti-hint { font-size: 12px; color: var(--muted); }
</style>
