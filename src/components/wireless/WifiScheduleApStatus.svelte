<script lang="ts">
  // Whether each Adopted access point has the Gateway's Wi-Fi schedules (U-SCHED-AP).
  import { tr } from '../../lib/i18n';
  import type { MirrorOutcome } from '../../lib/wifiScheduleMesh';

  interface Props {
    rows: MirrorOutcome[];
    checking: boolean;
    busy: boolean;
    readOnly: boolean;
    onUpdate: () => void;
  }
  let { rows, checking, busy, readOnly, onUpdate }: Props = $props();

  const behind = $derived(rows.some((r) => (!r.ok && !r.signIn) || r.changed > 0));
</script>

<section class="wsa" aria-labelledby="wsa-h">
  <div class="wsa-h">
    <h3 id="wsa-h">{tr('wifisched.apsTitle', 'Adopted access points')}</h3>
    {#if !readOnly && behind}
      <button class="btn sm" type="button" onclick={onUpdate} disabled={busy || checking}>
        {tr('wifisched.apsUpdate', 'Update now')}
      </button>
    {/if}
  </div>
  {#if checking && rows.length === 0}
    <p class="hint">{tr('wifisched.apsChecking', 'Checking access points…')}</p>
  {:else}
    <ul class="wsa-list">
      {#each rows as r (r.ip)}
        <li class="wsa-row">
          <span class="wsa-name"><span class="node-badge node-adopt">{r.name}</span></span>
          {#if r.signIn}
            <span class="statechip st-sched">{tr('wifisched.apsSignIn', 'Sign-in needed')}</span>
            <span class="hint wsa-why">{r.error}</span>
          {:else if !r.ok}
            <span class="statechip st-paused">{tr('wifisched.apsNotUpdated', 'Not updated')}</span>
            <span class="hint wsa-why">{r.error}</span>
          {:else if r.changed > 0}
            <span class="statechip st-sched">{tr('wifisched.apsBehind', 'Not up to date')}</span>
          {:else}
            <span class="statechip st-ok">{tr('wifisched.apsSynced', 'Up to date')}</span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .wsa {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .wsa-h {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  .wsa-h h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .wsa > .hint {
    margin: 0;
  }
  .wsa-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 10px;
  }
  .wsa-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
  }
  .wsa-name {
    min-width: 0;
    max-width: 100%;
  }
  .wsa-why {
    font-size: 12.5px;
  }
</style>
