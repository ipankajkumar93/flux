<script lang="ts">
  // A text whose numbers are private: a device count ("14 online") or an uptime ("Up 6d 4h"). With the eye in the top
  // bar closed only the numbers are blurred (with the unit written onto them), the words stay readable.
  import { splitNumbers } from '../lib/privacyNumbers';

  let { text }: { text: string | number } = $props();
</script>

<span>
  {#each splitNumbers(String(text)) as part, i (i)}{#if part.number}<span class="num" data-private-always>
        {part.text}
      </span>{:else}{part.text}{/if}{/each}
</span>

<style>
  /* A blur needs a box; the text keeps its line. */
  .num {
    display: inline-block;
  }
</style>
