<script lang="ts">
  // One row of "Copies outside this router": icon, name and state. It either holds one button (action)
  // or opens to show more (children).
  import type { Snippet } from 'svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    icon: string;
    title: string;
    status: string;
    action?: Snippet;
    children?: Snippet;
  }
  let { icon, title, status, action, children }: Props = $props();
</script>

{#snippet head()}
  <span class="src-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
  <span class="src-t"><b>{title}</b><small>{status}</small></span>
{/snippet}

{#if children}
  <details class="sc-sec">
    <summary class="src-row">
      {@render head()}
      <span class="src-chev" aria-hidden="true"><Icon name="i-chevron" size={16} /></span>
    </summary>
    <div class="src-b">{@render children()}</div>
  </details>
{:else}
  <div class="src-row">
    {@render head()}
    {@render action?.()}
  </div>
{/if}

<style>
  .src-row {
    display: flex;
    align-items: center;
    gap: 8px 12px;
    min-height: 60px;
    padding: 10px 14px;
    list-style: none;
  }
  summary.src-row {
    cursor: pointer;
  }
  summary.src-row::-webkit-details-marker {
    display: none;
  }
  summary.src-row:hover {
    background: var(--hover-bg);
  }
  .src-ic {
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    width: 34px;
    height: 34px;
    border-radius: 9px;
    background: var(--panel-2);
    color: var(--muted);
  }
  .src-t {
    display: grid;
    flex: 1 1 0;
    gap: 2px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .src-t b {
    font-size: 14px;
    font-weight: 600;
  }
  .src-t small {
    color: var(--muted);
    font-size: 12.5px;
  }
  .src-chev {
    display: inline-flex;
    color: var(--muted);
    transition: transform 0.15s;
  }
  details[open] .src-chev {
    transform: rotate(180deg);
  }
  .src-b {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 4px 14px 16px 60px;
  }
  @media (max-width: 520px) {
    .src-row:not(summary) {
      flex-wrap: wrap;
    }
    .src-row:not(summary) .src-t {
      flex-basis: calc(100% - 46px);
    }
    .src-b {
      padding-left: 14px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .src-chev {
      transition: none;
    }
  }
</style>
