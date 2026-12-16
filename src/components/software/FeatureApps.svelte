<script lang="ts">
  // One-click router feature apps: installed ones open their screen, the others install their package.
  import { isAdoptedAp } from '../../lib/meshMembership';
  import { featureAppsFor } from '../../lib/software';
  import { go, session } from '../../lib/stores';

  interface Props {
    installedNames: Set<string>;
    installedFeatureIds: Set<string>;
    canInstall: boolean;
    busy: boolean;
    onInstall: (pkg: string) => void;
  }
  let { installedNames, installedFeatureIds, canInstall, busy, onInstall }: Props = $props();
</script>

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h">
    <h2>Router Features &amp; Apps</h2>
    <span class="sub">1-click install</span>
  </div>
  <div class="panel-b appgrid">
    {#each featureAppsFor($isAdoptedAp) as a (a.id)}
      {@const inst = installedNames.has(a.pkg) || installedFeatureIds.has(a.id)}
      <div class="appcard">
        <div class="appname">
          <span>{a.label}</span>
          <span class="statechip {inst ? 'st-ok' : 'st-sched'}">{inst ? 'Installed' : 'Available'}</span>
        </div>
        <div class="apphint">{a.hint}</div>
        <div style="display:flex;gap:8px;margin-top:10px">
          {#if inst && a.screen}
            <button class="btn sm primary" onclick={() => go(a.screen!)}>Open ›</button>
          {:else if !inst && canInstall && !$session.readOnly}
            <button class="btn sm" onclick={() => onInstall(a.pkg)} disabled={busy}>Install {a.pkg}</button>
          {/if}
        </div>
      </div>
    {/each}
  </div>
</div>

<style>
  .appgrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(225px, 100%), 1fr));
    gap: 12px;
  }
  .appcard {
    text-align: left;
    padding: 13px 14px;
    border: 1px solid var(--line-soft);
    border-radius: 12px;
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
  }
  .appname {
    font-weight: 700;
    font-size: 14.5px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .apphint {
    color: var(--muted);
    font-size: 13px;
    margin-top: 4px;
    flex: 1;
  }
</style>
