<script lang="ts">
  import type { Snippet } from 'svelte';
  // Where a device's limits are kept, or why they cannot be changed here: Parental Controls and the Device Inspector.
  interface Props {
    warn?: boolean;
    /** No space above (the parent spaces its children itself). */
    flush?: boolean;
    role?: 'status' | 'note';
    children: Snippet;
    action?: Snippet | undefined;
  }
  let { warn = false, flush = false, role = 'status', children, action }: Props = $props();
</script>

<div class="lim-note" class:warn class:flush {role}>
  <span>{@render children()}</span>
  {@render action?.()}
</div>

<style>
  .lim-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin: 12px 0 0;
    padding: 10px 12px;
    border: 1px solid var(--line-soft);
    border-radius: 10px;
    background: var(--panel-2);
    font-size: 13px;
  }
  .lim-note.warn {
    border-color: var(--warn);
  }
  .lim-note.flush {
    margin: 0;
  }
</style>
