<script lang="ts">
  // Shared notice when the router has no public IPv4 address of its own (F-4 / WAN-11).
  import { tr } from '../lib/i18n';
  import type { NatNotice as NatInfo } from '../lib/connectionCheck';
  import Notice from './Notice.svelte';

  interface Props {
    nat: NatInfo;
    class?: string;
  }
  let { nat, class: className = '' }: Props = $props();
</script>

<Notice role="note" class={className}>
  <b>
    {nat.kind === 'cgnat'
      ? tr('conncheck.natCgnatTitle', 'Shared provider address (carrier-grade NAT)')
      : tr('conncheck.natDoubleTitle', 'Another router in front of this one')}
  </b>
  <div>{nat.text}</div>
</Notice>
