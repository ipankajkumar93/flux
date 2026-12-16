<script lang="ts">
  // Hostname, time zone and the router clock (sync from this browser).
  import { session } from '../../lib/stores';
  import { TIMEZONES, type SysCfg, type TzEntry } from '../../lib/system';
  import Help from '../Help.svelte';

  interface Props {
    cfg: SysCfg;
    timezones: TzEntry[];
    routerTime: number | null;
    dirty: boolean;
    busy: boolean;
    onSyncTime: () => void;
    onApply: () => void;
  }
  let { cfg = $bindable(), timezones, routerTime, dirty, busy, onSyncTime, onApply }: Props = $props();

  function onZone(e: Event) {
    const zn = (e.target as HTMLSelectElement).value;
    const tz = timezones.find((t) => t.zonename === zn) ?? TIMEZONES.find((t) => t.zonename === zn);
    if (tz) {
      cfg.zonename = tz.zonename;
      cfg.timezone = tz.timezone;
    }
  }
</script>

<div class="panel" style="max-width:740px;margin-bottom:18px">
  <div class="panel-h"><h2>General</h2></div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        Hostname<Help text="The hostname shown on your network and in the title bar (not the login username)." />
      </div>
      <div class="ctl"><input type="text" bind:value={cfg.hostname} disabled={$session.readOnly} /></div>
    </div>
    <div class="form-row">
      <div class="lbl">Time zone<Help text="Sets the clock used for logs and schedules." /></div>
      <div class="ctl">
        <select value={cfg.zonename} onchange={onZone} disabled={$session.readOnly}>
          {#each timezones as t (t.zonename)}<option value={t.zonename}>{t.zonename}</option>{/each}
        </select>
      </div>
    </div>
    {#if routerTime != null}
      <div class="form-row">
        <div class="lbl">Router clock</div>
        <div class="ctl" style="flex-wrap:wrap">
          <div class="ro-box">
            <div class="ro-row">
              <span class="ro-tag">Time</span><span class="ro-val mono">
                {new Date(routerTime * 1000).toLocaleString()}
              </span>
            </div>
          </div>
          {#if !$session.readOnly}<button class="btn sm" type="button" onclick={onSyncTime} disabled={busy}>
              Sync with browser
            </button>{/if}
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onApply} disabled={!dirty || busy}>Apply</button>
      </div>{/if}
  </div>
</div>
