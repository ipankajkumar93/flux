<script lang="ts">
  // Whether each Adopted access point has the Gateway's Wi-Fi schedules (U-SCHED-AP).
  import ApNodeIdentity from '../ApNodeIdentity.svelte';
  import ApSignInNote from '../ApSignInNote.svelte';
  import Loading from '../Loading.svelte';
  import { nodeBadge } from '../../lib/fleet';
  import { tr } from '../../lib/i18n';
  import type { MirrorOutcome } from '../../lib/wifiScheduleMesh';

  interface Props {
    rows: MirrorOutcome[];
    checking: boolean;
    busy: boolean;
    readOnly: boolean;
    onUpdate: () => void;
    onSignedIn: () => unknown;
  }
  let { rows, checking, busy, readOnly, onUpdate, onSignedIn }: Props = $props();

  // The note names the ones that need a sign-in; the list holds only the others.
  const listed = $derived(rows.filter((r) => !r.signIn));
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
    <Loading at="schedule-access-points" line label={tr('wifisched.apsChecking', 'Checking access points…')} />
  {:else}
    <ApSignInNote nodes={rows.filter((r) => r.signIn)} disabled={busy || checking} {onSignedIn}>
      {tr('wifisched.signInWhy', 'These schedules are not copied there until you sign in.')}
    </ApSignInNote>
    {#if listed.length}
      <div class="ap-tbl-wrap ap-tbl-box wsa-list">
        <table class="clients ap-tbl">
          <thead>
            <tr>
              <th>{tr('common.router', 'Router')}</th>
              <th>{tr('common.mode', 'Mode')}</th>
              <th>{tr('common.status', 'Status')}</th>
            </tr>
          </thead>
          <tbody>
            {#each listed as r (r.ip)}
              <tr class="wsa-row">
                <td><ApNodeIdentity name={r.name} ip={r.ip} /></td>
                <td><span class={nodeBadge('adopt')}>{tr('common.adoptedAp', 'Adopted AP')}</span></td>
                <td>
                  <div class="wsa-state">
                    {#if !r.ok}
                      <span class="statechip st-paused">{tr('wifisched.apsNotUpdated', 'Not updated')}</span>
                      <span class="hint wsa-why">{r.error}</span>
                    {:else if r.changed > 0}
                      <span class="statechip st-sched">{tr('wifisched.apsBehind', 'Not up to date')}</span>
                    {:else}
                      <span class="statechip st-ok">{tr('wifisched.apsSynced', 'Up to date')}</span>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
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
  .wsa > :global(.loading-box) {
    margin: 0;
  }
  .wsa-list {
    margin-top: 8px;
  }
  .wsa-state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
  }
  .wsa-why {
    font-size: 12.5px;
  }
</style>
