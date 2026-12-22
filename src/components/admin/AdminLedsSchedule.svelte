<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Night Mode LEDs (all on/off, per-LED trigger) and the scheduled reboot.
  import { DOW, parseSchedTime, schedTimeText } from '../../lib/adminView';
  import { go, session } from '../../lib/stores';
  import type { LedCfg, LedNetDeviceOption, RebootSchedule } from '../../lib/system';
  import Help from '../Help.svelte';
  import LedDeviceSelect from '../LedDeviceSelect.svelte';

  interface Props {
    leds: LedCfg[];
    netDevices: LedNetDeviceOption[];
    sched: RebootSchedule;
    busy: boolean;
    schedBusy: boolean;
    onToggleLeds: (on: boolean) => void;
    onSaveLed: (led: LedCfg) => void;
    onSaveSchedule: () => void;
  }
  let {
    leds = $bindable(),
    netDevices,
    sched = $bindable(),
    busy,
    schedBusy,
    onToggleLeds,
    onSaveLed,
    onSaveSchedule
  }: Props = $props();

  function onSchedTime(e: Event) {
    const t = parseSchedTime((e.target as HTMLInputElement).value);
    sched.hour = t.hour;
    sched.minute = t.minute;
  }
</script>

{#if !$session.readOnly}
  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h">
      <h2>{tr('adminLedsSchedule.statusLedsNightMode', 'Status LEDs (Night Mode)')}</h2>
      <span class="sub">{tr('adminLedsSchedule.leds', '{count} LEDs', { count: leds.length })}</span>
    </div>
    <div class="panel-b">
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        {#if leds.length}
          <button class="btn" onclick={() => onToggleLeds(false)} disabled={busy}>{tr('adminLedsSchedule.turnAllLedsOff', 'Turn all LEDs off')}</button>
          <button class="btn" onclick={() => onToggleLeds(true)} disabled={busy}>{tr('adminLedsSchedule.turnLedsOn', 'Turn LEDs on')}</button>
        {/if}
        <button class="btn sm" type="button" onclick={() => go('hub-system', 'leds')}>{tr('adminLedsSchedule.openLedConfig', 'Open LED Config ›')}</button>
      </div>
      {#if leds.length}
        <details class="adv">
          <summary>{tr('adminLedsSchedule.perLedTriggerRulesLuci', 'Per-LED trigger rules (LuCI LED Configuration)')}</summary>
          <div class="advb">
            {#each leds as led, i (led.id)}
              <div class="form-row">
                <div class="lbl">
                  <b>{led.name}</b>{#if led.sysfs}<small class="mono">{led.sysfs}</small>{/if}
                </div>
                <div class="ctl" style="flex-wrap:wrap">
                  <select bind:value={leds[i]!.trigger} disabled={busy}>
                    {#each led.triggers as tr (tr.value)}<option value={tr.value}>{tr.label}</option>{/each}
                    {#if !led.triggers.some((x) => x.value === led.trigger)}<option value={led.trigger}>
                        {led.trigger}
                      </option>{/if}
                  </select>
                  {#if led.trigger === 'netdev'}
                    <LedDeviceSelect
                      bind:value={leds[i]!.dev}
                      options={netDevices}
                      disabled={busy}
                      ariaLabel={tr('adminLedsSchedule.networkDeviceFor', 'Network device for {id}', { id: led.name || led.id })}
                      minWidth="200px"
                    />
                  {/if}
                  <button class="btn sm primary" type="button" onclick={() => onSaveLed(led)} disabled={busy}>
                    {tr('common.save', 'Save')}
                  </button>
                </div>
              </div>
            {/each}
          </div>
        </details>
      {/if}
    </div>
  </div>
{/if}

<div class="panel" style="max-width:740px;margin-bottom:18px">
  <div class="panel-h">
    <h2>{tr('adminLedsSchedule.scheduledReboot', 'Scheduled reboot')}</h2>
    <span class="statechip {sched.enabled ? 'st-ok' : 'st-sched'}">{sched.enabled ? tr('common.active', 'Active') : tr('adminLedsSchedule.optional', 'Optional')}</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('adminLedsSchedule.rebootAutomatically', 'Reboot automatically')}<Help text={tr('adminLedsSchedule.restartTheRouterOnA', 'Restart the router on a schedule. The network drops for about a minute.')} />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={sched.enabled} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if sched.enabled}
      <div class="form-row">
        <div class="lbl">{tr('adminLedsSchedule.when', 'When')}</div>
        <div class="ctl">
          <select bind:value={sched.day} disabled={$session.readOnly}>
            {#each DOW as d (d.v)}<option value={d.v}>{d.label}</option>{/each}
          </select>
          <span class="hint">{tr('adminLedsSchedule.at', 'at')}</span>
          <input type="time" value={schedTimeText(sched)} onchange={onSchedTime} disabled={$session.readOnly} />
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onSaveSchedule} disabled={schedBusy}>
          {schedBusy ? tr('common.saving', 'Saving…') : tr('adminLedsSchedule.saveSchedule', 'Save schedule')}
        </button>
      </div>{/if}
  </div>
</div>
