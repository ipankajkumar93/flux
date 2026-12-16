<script lang="ts">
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
      <h2>Status LEDs (Night Mode)</h2>
      <span class="sub">{leds.length} LEDs</span>
    </div>
    <div class="panel-b">
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        {#if leds.length}
          <button class="btn" onclick={() => onToggleLeds(false)} disabled={busy}>Turn all LEDs off</button>
          <button class="btn" onclick={() => onToggleLeds(true)} disabled={busy}>Turn LEDs on</button>
        {/if}
        <button class="btn sm" type="button" onclick={() => go('hub-system', 'leds')}>Open LED Config ›</button>
      </div>
      {#if leds.length}
        <details class="adv">
          <summary>Per-LED trigger rules (LuCI LED Configuration)</summary>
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
                      ariaLabel="Network device for {led.name || led.id}"
                      minWidth="200px"
                    />
                  {/if}
                  <button class="btn sm primary" type="button" onclick={() => onSaveLed(led)} disabled={busy}>
                    Save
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
    <h2>Scheduled reboot</h2>
    <span class="statechip {sched.enabled ? 'st-ok' : 'st-sched'}">{sched.enabled ? 'Active' : 'Optional'}</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        Reboot automatically<Help text="Restart the router on a schedule. The network drops for about a minute." />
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
        <div class="lbl">When</div>
        <div class="ctl">
          <select bind:value={sched.day} disabled={$session.readOnly}>
            {#each DOW as d (d.v)}<option value={d.v}>{d.label}</option>{/each}
          </select>
          <span class="hint">at</span>
          <input type="time" value={schedTimeText(sched)} onchange={onSchedTime} disabled={$session.readOnly} />
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onSaveSchedule} disabled={schedBusy}>
          {schedBusy ? 'Saving…' : 'Save schedule'}
        </button>
      </div>{/if}
  </div>
</div>
