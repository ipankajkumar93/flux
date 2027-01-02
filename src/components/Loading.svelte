<script lang="ts">
  // The one look of everything that is still loading: a page, a tab, a part of a card, a window. Cards have the size of
  // what comes next (loadingShape.ts), so nothing jumps. Without a known size only the words are shown, never a made-up card.
  import { onMount, untrack } from 'svelte';
  import { tr } from '../lib/i18n';
  import { learnShape, lower, placeNow, shapeFor, type Shape } from '../lib/loadingShape';

  interface Props {
    /** Name of the place, for a part of a page or a window. Without it: the open page, tab and sub tab. */
    at?: string;
    /** Inside a card or window: the words in the middle of the space, no cards of its own. */
    inline?: boolean;
    /** One line in a text. */
    line?: boolean;
    label?: string;
  }
  let { at, inline = false, line = false, label = tr('common.loading', 'Loading…') }: Props = $props();

  const place = untrack(() => at) ?? placeNow();
  /** Smaller cards only get the turning ring: the words would not fit. */
  const WORDS = { width: 110, height: 52 };

  let el = $state<HTMLElement>();
  let shape = $state<Shape | null>(null);
  let down = $state(0);
  const cards = $derived(inline || line ? [] : (shape?.b ?? []));
  /** Nothing came here the last time: no space and no words for something that is not there. */
  const nothing = $derived(shape?.h === 0);

  onMount(() => {
    if (!el) return;
    shape = shapeFor(place, el.clientWidth);
    if (shape && !inline && !line) down = lower(el, shape);
    return learnShape(el, place);
  });
</script>

{#snippet words(small = false)}
  <span class="loading-words">
    <span class="spin u-border-color-line u-border-top-color-accent" aria-hidden="true"></span>{small ? '' : label}
  </span>
{/snippet}

<div
  bind:this={el}
  class="loading-box"
  class:inline
  class:line
  class:nothing
  role="status"
  aria-busy="true"
  style:height={shape ? `${shape.h + down}px` : undefined}
>
  {#if cards.length && shape}
    <span class="sr-only">{label}</span>
    {#each cards as [x, y, w, h], i (i)}
      <div
        class="loading-card"
        aria-hidden="true"
        style:left="{x / 10}%"
        style:top="{y + down}px"
        style:width="{w / 10}%"
        style:height="{h}px"
      >
        {@render words(h < WORDS.height || (w * shape.w) / 1000 < WORDS.width)}
      </div>
    {/each}
  {:else}
    {@render words()}
  {/if}
</div>
