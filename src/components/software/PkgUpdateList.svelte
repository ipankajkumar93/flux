<script lang="ts">
  // Results of a package update check (U-PKG-UPDATES): add-ons with Update buttons, firmware parts
  // as information only. Package names and versions come from the router: text interpolation only.
  import { tr } from '../../lib/i18n';
  import type { PkgUpdate, UpdateOutcome } from '../../lib/pkgUpdates';

  interface Props {
    addons: PkgUpdate[];
    firmware: PkgUpdate[];
    outcomes: Record<string, UpdateOutcome>;
    busy: boolean;
    readOnly: boolean;
    onUpdate: (items: PkgUpdate[]) => void;
  }
  let { addons, firmware, outcomes, busy, readOnly, onUpdate }: Props = $props();

  const failed = $derived(Object.values(outcomes).filter((o) => !o.ok));
</script>

<section class="pu-sec" aria-label={tr('pkgup.addons', 'Add-on packages')}>
  <div class="pu-h">
    <h3>{tr('pkgup.addons', 'Add-on packages')} <span class="cnt-pill">{addons.length}</span></h3>
    {#if addons.length > 1 && !readOnly}
      <button class="btn sm good" type="button" disabled={busy} onclick={() => onUpdate(addons)}>
        {tr('pkgup.updateAll', 'Update all add-ons')}
      </button>
    {/if}
  </div>
  {#if addons.length === 0}
    <p class="hint">{tr('pkgup.addonsNone', 'All add-on packages are up to date.')}</p>
  {:else}
    <ul class="pu-list">
      {#each addons as p (p.name)}
        {@const o = outcomes[p.name]}
        <li>
          <span class="pu-name mono">{p.name}</span>
          <span class="pu-ver mono">{p.from} → {p.to}</span>
          {#if o && !o.ok}
            <span class="statechip st-paused">{tr('pkgup.notUpdated', 'Not updated')}</span>
          {/if}
          {#if !readOnly}
            <button class="btn sm" type="button" disabled={busy} onclick={() => onUpdate([p])}>
              {tr('pkgup.update', 'Update')}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#each failed as o (o.name)}
    <p class="pu-err" role="alert"><b class="mono">{o.name}</b>: {o.message}</p>
  {/each}
</section>

{#if firmware.length > 0}
  <details class="adv pu-sec">
    <summary>
      <span>{tr('pkgup.firmwareParts', 'Firmware parts')} <span class="cnt-pill">{firmware.length}</span></span>
    </summary>
    <div class="advb">
      <p class="hint">
        {tr(
          'pkgup.firmwareWhy',
          'These come with the next firmware update. Kernel modules must match the running kernel, and core services (web server, DNS, DHCP, SSH) would restart while updating, so Flux does not update them one by one.'
        )}
      </p>
      <ul class="pu-list">
        {#each firmware as p (p.name)}
          <li>
            <span class="pu-name mono">{p.name}</span>
            <span class="pu-ver mono">{p.from} → {p.to}</span>
          </li>
        {/each}
      </ul>
    </div>
  </details>
{/if}

<style>
  .pu-sec {
    margin-top: 16px;
  }
  .pu-h {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .pu-h h3 {
    margin: 0;
    font-size: 14px;
  }
  .pu-list {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .pu-list li {
    display: flex;
    align-items: center;
    gap: 8px 12px;
    flex-wrap: wrap;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    min-height: 44px;
  }
  .pu-name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .pu-ver {
    color: var(--ink-dim);
    font-size: 12px;
    overflow-wrap: anywhere;
    flex: 1 1 180px;
  }
  .pu-err {
    margin: 8px 0 0;
    color: var(--crit-text);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
