<script lang="ts">
  // Top of Overview while this router has no root password (user decision 2026-12-29). It cannot be closed: it goes
  // as soon as a password is set, here, in LuCI or over SSH (Topbar.svelte asks again while one is missing).
  import { tr } from '../../lib/i18n';
  import { openPasswordCard } from '../../lib/jump';
  import { rootPasswordMissing } from '../../lib/rootPassword';
  import { session } from '../../lib/stores';
  import Notice from '../Notice.svelte';
</script>

{#if $rootPasswordMissing}
  <Notice tone="crit" role="status">
    <b>{tr('shell.noRouterPassword', 'No router password is set.')}</b>
    {tr('shell.noRouterPasswordText', 'Anyone on your network can sign in and change this router.')}
    {#snippet action()}
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => openPasswordCard()}>
          {tr('common.setPassword', 'Set password')}
        </button>
      {/if}
    {/snippet}
  </Notice>
{/if}
