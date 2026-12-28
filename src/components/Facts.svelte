<script lang="ts">
  // Read-only details: one group of label + value rows (<dt>/<dd> children), with an optional heading and menu icon.
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  interface Props {
    title?: string;
    icon?: string;
    tone?: string;
    /** A line above, between groups of one card. */
    divided?: boolean;
    /** Two label + value pairs per line where the card is wide enough. */
    pairs?: boolean;
    /** Labels that are not ours or are long (network names, changed settings): the column fits the longest one. */
    wide?: boolean;
    class?: string;
    children: Snippet;
  }
  let {
    title = '',
    icon = '',
    tone = 'slate',
    divided = false,
    pairs = false,
    wide = false,
    class: cls = '',
    children
  }: Props = $props();
</script>

<section class="facts {cls}" class:divided class:pairs class:wide>
  {#if title}
    <h3>
      <span class="hcard-ic tone-{tone}" aria-hidden="true"><Icon name={icon} size={15} /></span>
      {title}
    </h3>
  {/if}
  <dl>{@render children()}</dl>
</section>

<style>
  .facts {
    container-type: inline-size;
    min-width: 0;
    width: 100%;
  }
  .divided {
    padding: 14px 0;
    border-top: 1px solid var(--line-soft);
  }
  .divided:last-of-type {
    padding-bottom: 0;
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0 0 9px;
    font-size: 14.5px;
    font-weight: 700;
    color: var(--ink);
  }
  h3 .hcard-ic {
    width: 28px;
    height: 28px;
    border-radius: 9px;
  }
  /* One fixed label column, so the values of every group start on the same line. */
  dl {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    gap: 7px 14px;
    align-items: baseline;
    margin: 0;
    font-size: 14px;
    line-height: 1.4;
  }
  .wide dl {
    grid-template-columns: fit-content(45%) minmax(0, 1fr);
  }
  dl :global(dt) {
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--muted);
  }
  dl :global(dd) {
    margin: 0;
    min-width: 0;
    font-weight: 600;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  /* A label with several values: they stay in the value column. */
  dl :global(dd + dd) {
    grid-column: 2;
  }
  dl :global(dd small) {
    display: block;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
  }
  dl :global(dd.quiet) {
    font-weight: 500;
    color: var(--ink-dim);
  }
  dl :global(dd.bad) {
    color: var(--crit-text);
  }
  dl :global(dd .was) {
    font-weight: 500;
    color: var(--muted);
  }
  /* A box inside a card on a 320 px phone: the value under its label, so addresses stay whole. */
  @container (max-width: 220px) {
    dl,
    .wide dl {
      grid-template-columns: minmax(0, 1fr);
      row-gap: 2px;
    }
    dl :global(dd + dd) {
      grid-column: 1;
    }
    dl :global(dd + dt) {
      margin-top: 6px;
    }
  }
  @container (min-width: 560px) {
    .pairs dl {
      grid-template-columns: 104px minmax(0, 1fr) 104px minmax(0, 1fr);
      row-gap: 12px;
    }
  }
</style>
