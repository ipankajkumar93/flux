<script lang="ts">
  import { tr } from '../lib/i18n';
  // Round button at the bottom right: back to the top of a page that has been scrolled down.
  import Icon from './Icon.svelte';

  interface Props {
    /** The scrolling element (the page area, not the window). */
    target: HTMLElement | undefined;
  }
  let { target }: Props = $props();

  /** One click of the mouse wheel (about 50 to 100 px) is enough. */
  const SHOW_AFTER = 40;
  let shown = $state(false);

  $effect(() => {
    const el = target;
    if (!el) return;
    const update = () => (shown = el.scrollTop > SHOW_AFTER);
    update();
    el.addEventListener('scroll', update, { passive: true });
    return () => el.removeEventListener('scroll', update);
  });
  // Room below the last card, so the button never covers it.
  $effect(() => {
    target?.classList.toggle('has-to-top', shown);
  });

  function toTop() {
    if (!target) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollTo({ top: 0, behavior: calm ? 'instant' : 'smooth' });
    // The button goes away: keep the keyboard in the page.
    target.focus({ preventScroll: true });
  }
</script>

{#if shown}
  <button
    class="to-top"
    type="button"
    onclick={toTop}
    aria-label={tr('backToTop.backToTop', 'Back to top')}
    title={tr('backToTop.backToTop', 'Back to top')}
  >
    <Icon name="i-arrow-up" size={20} />
  </button>
{/if}

<style>
  .to-top {
    position: fixed;
    right: 22px;
    bottom: 22px;
    z-index: 40;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 2px solid var(--accent);
    border-radius: 50%;
    background: var(--panel);
    color: var(--accent-text);
    box-shadow: var(--shadow);
    cursor: pointer;
  }
  .to-top:hover {
    border-color: var(--accent-deep);
    background: var(--accent-soft);
  }
  @media (max-width: 600px) {
    .to-top {
      right: 14px;
      bottom: 14px;
    }
  }
  :global(.main.has-to-top) {
    padding-bottom: 84px;
  }
  :global(.main:focus) {
    outline: none;
  }
</style>
