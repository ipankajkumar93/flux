<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onDestroy } from 'svelte';
  import { portal } from '../lib/uiMotion';

  // Viewport-aware, touch-friendly "?" help tooltip that never clips inside
  // transformed cards (.hcard:hover), overflow-x tables, or near screen edges.
  interface Props {
    text: string;
  }

  let { text }: Props = $props();

  let btn = $state<HTMLButtonElement>();
  let open = $state(false);
  let x = $state(0);
  let y = $state(0);
  let placeBelow = $state(false);

  function reposition() {
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const tipW = Math.min(280, vw - 24);
    const half = tipW / 2;
    x = Math.max(12 + half, Math.min(vw - 12 - half, r.left + r.width / 2));
    placeBelow = r.top < 110;
    y = placeBelow ? r.bottom + 8 : r.top - 8;
  }

  function show() {
    reposition();
    open = true;
  }
  function hide() {
    open = false;
  }
  // A tap also sends "mouse over" and "focus" before its click: opening on those made the click close it again (HW-96).
  const isMouse = (e: PointerEvent) => e.pointerType === 'mouse';
  function onFocus() {
    if (btn?.matches(':focus-visible')) show();
  }
  function toggle(e: MouseEvent) {
    e.stopPropagation();
    if (open) hide();
    else show();
  }
  function onDocClick(e: MouseEvent) {
    if (open && btn && !btn.contains(e.target as Node)) open = false;
  }
  /** Reaching the button with Tab can scroll the page: the text follows then, other scrolling closes it. */
  function onScroll() {
    if (!open) return;
    const r = btn?.getBoundingClientRect();
    if (r && r.bottom > 0 && r.top < window.innerHeight && btn?.matches(':focus-visible')) reposition();
    else hide();
  }
  function onKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') open = false;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
  }
  onDestroy(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    }
  });
</script>

<button
  bind:this={btn}
  type="button"
  class="help"
  aria-label={tr('help.help', 'Help')}
  aria-expanded={open}
  onpointerenter={(e) => isMouse(e) && show()}
  onpointerleave={(e) => isMouse(e) && hide()}
  onfocus={onFocus}
  onblur={hide}
  onclick={toggle}
>?</button>

{#if open}
  <div
    use:portal
    class="help-float"
    class:below={placeBelow}
    role="tooltip"
    style="left:{x}px;top:{y}px"
  >{text}</div>
{/if}
