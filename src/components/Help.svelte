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
  // 0 = closed, 1 = mouse hover (transient), 2 = pinned (click/tap/keyboard focus).
  let mode = $state(0);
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

  function show(next = 2) {
    reposition();
    mode = next;
  }
  function hide() {
    mode = 0;
  }
  // A tap also sends "mouse over" and "focus" before its click: opening on those made the click close it again (HW-96).
  // On desktop, hovering opens transiently (1) and clicking pins it open (2) instead of closing it right away.
  const isMouse = (e: PointerEvent) => e.pointerType === 'mouse';
  // Where the mouse is. Not `:hover`: a touch screen with a mouse does not update it while the page scrolls.
  let mouse = { x: -1, y: -1 };
  const noteMouse = (e: PointerEvent) => (mouse = { x: e.clientX, y: e.clientY });
  const underMouse = (r: DOMRect) => mouse.x >= r.left && mouse.x <= r.right && mouse.y >= r.top && mouse.y <= r.bottom;
  function onEnter(e: PointerEvent) {
    noteMouse(e);
    if (isMouse(e) && !mode) show(1);
  }
  function onFocus() {
    if (btn?.matches(':focus-visible') && !mode) show();
  }
  function toggle(e: MouseEvent) {
    e.stopPropagation();
    if (mode === 2) hide();
    else show();
  }
  function onDocClick(e: MouseEvent) {
    if (mode && btn && !btn.contains(e.target as Node)) hide();
  }
  /**
   * The text follows its button while that is on screen: pinned always, by mouse only as long as the mouse is on it.
   * A label that loads late moves the page by a few pixels; that must not close what is being read.
   */
  function onScroll() {
    if (!mode) return;
    const r = btn?.getBoundingClientRect();
    if (r && (mode === 2 ? r.bottom > 0 && r.top < window.innerHeight : underMouse(r))) reposition();
    else hide();
  }
  function onKey(e: KeyboardEvent) {
    if (mode && e.key === 'Escape') hide();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    onDestroy(() => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    });
  }
</script>

<button
  bind:this={btn}
  type="button"
  class="help"
  aria-label={tr('help.help', 'Help')}
  aria-expanded={mode > 0}
  onpointerenter={onEnter}
  onpointermove={noteMouse}
  onpointerleave={(e) => isMouse(e) && mode === 1 && hide()}
  onfocus={onFocus}
  onblur={hide}
  onclick={toggle}
>?</button>

{#if mode}
  <div
    use:portal
    class="help-float"
    class:below={placeBelow}
    role="tooltip"
    style="left:{x}px;top:{y}px"
  >{text}</div>
{/if}
