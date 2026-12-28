<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Hostname, time zone and the router clock (sync from this browser).
  import { session } from '../../lib/stores';
  import { TIMEZONES, type SysCfg, type TzEntry } from '../../lib/system';
  import Facts from '../Facts.svelte';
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

  const clock = $derived(new Date((routerTime ?? 0) * 1000));

  function onZone(e: Event) {
    const zn = (e.target as HTMLSelectElement).value;
    const tz = timezones.find((t) => t.zonename === zn) ?? TIMEZONES.find((t) => t.zonename === zn);
    if (tz) {
      cfg.zonename = tz.zonename;
      cfg.timezone = tz.timezone;
    }
  }
</script>

<div class="panel u-max-w-740 u-mb-18">
  <div class="panel-h"><h2>{tr('adminGeneral.general', 'General')}</h2></div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('common.hostname', 'Hostname')}<Help text={tr('adminGeneral.theHostnameShownOnYour', 'The hostname shown on your network and in the title bar (not the login username).')} />
      </div>
      <div class="ctl"><input type="text" bind:value={cfg.hostname} disabled={$session.readOnly} /></div>
    </div>
    <div class="form-row">
      <div class="lbl">{tr('common.timeZone', 'Time zone')}<Help text={tr('adminGeneral.setsTheClockUsedFor', 'Sets the clock used for logs and schedules.')} /></div>
      <div class="ctl">
        <select value={cfg.zonename} onchange={onZone} disabled={$session.readOnly}>
          {#each timezones as t (t.zonename)}<option value={t.zonename}>{t.zonename}</option>{/each}
        </select>
      </div>
    </div>
    {#if routerTime != null}
      <div class="form-row">
        <div class="lbl">{tr('adminGeneral.routerClock', 'Router clock')}</div>
        <div class="ctl u-flex-wrap">
          <div class="clock">
            <Facts>
              <dt>{tr('common.time', 'Time')}</dt>
              <dd>{clock.toLocaleTimeString()}</dd>
              <dt>{tr('adminGeneral.date', 'Date')}</dt>
              <dd>{clock.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</dd>
            </Facts>
          </div>
          {#if !$session.readOnly}<button class="btn sm" type="button" onclick={onSyncTime} disabled={busy}>
              {tr('adminGeneral.syncWithBrowser', 'Sync with browser')}
            </button>{/if}
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onApply} disabled={!dirty || busy}>{tr('common.apply', 'Apply')}</button>
      </div>{/if}
  </div>
</div>

<style>
  .clock { flex: 1 1 260px; min-width: 0; }
</style>
