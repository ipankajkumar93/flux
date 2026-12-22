<svelte:options namespace="svg" />

<script lang="ts">
  // Data-flow beads over one topology link (decorative, aria-hidden). Every link path is drawn top to
  // bottom, so the beads travel downward. Styles: `.topo .flow` in src/app.css (off under reduced motion).
  let { d, stroke, width = 2.6 }: { d: string; stroke: string; width?: number } = $props();
</script>

<path class="flow" {d} {stroke} stroke-width={width + 1.4} aria-hidden="true" />
