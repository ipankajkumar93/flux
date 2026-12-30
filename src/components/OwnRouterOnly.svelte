<script lang="ts">
  // Guest and IoT networks run on the router they were made on. Adopted access points only copy the main networks
  // (meshSync.ts), so the page says where the name is missing (HW-101).
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { meshTargets } from '../lib/meshTargets';
  import Notice from './Notice.svelte';

  interface Props {
    /** The network as the page calls it: "Guest Wi-Fi", "IoT Wi-Fi". */
    network: string;
  }
  let { network }: Props = $props();
  let names = $state<string[]>([]);

  onMount(async () => {
    try {
      names = (await meshTargets()).filter((t) => t.kind === 'adopt').map((t) => t.name);
    } catch {
      names = []; // a remark only: the page works without it
    }
  });
</script>

{#if names.length}
  <Notice tone="info" role="note" class="u-max-w-720 u-mb-14">
    <strong>{tr('ownRouterOnly.title', '{network} is on this router only.', { network })}</strong>
    {tr(
      'ownRouterOnly.why',
      'Your access points do not broadcast it: {names}. A device can use it only in range of this router.',
      {
        names: names.join(', ')
      }
    )}
  </Notice>
{/if}
