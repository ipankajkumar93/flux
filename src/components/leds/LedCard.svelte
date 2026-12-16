<script lang="ts">
  // One LED rule, edited in place; Save writes it, Delete asks first (on the page).
  import { session } from '../../lib/stores';
  import { toggleMode } from '../../lib/ledsView';
  import type { LedCfg, LedNetDeviceOption } from '../../lib/system';
  import Help from '../Help.svelte';
  import LedDeviceSelect from '../LedDeviceSelect.svelte';
  import LedModeDropdown from './LedModeDropdown.svelte';

  interface Props {
    led: LedCfg;
    openModeMenu: string | null;
    rowDirty: boolean;
    sysfsChoices: string[];
    netDevices: LedNetDeviceOption[];
    busy: boolean;
    onSysfsChange: () => void;
    onDelete: () => void;
    onSave: () => void;
  }
  let {
    led = $bindable(),
    openModeMenu = $bindable(),
    rowDirty,
    sysfsChoices,
    netDevices,
    busy,
    onSysfsChange,
    onDelete,
    onSave
  }: Props = $props();

  const locked = $derived($session.readOnly || busy);
  const choices = $derived(Array.from(new Set([...sysfsChoices, ...(led.sysfs ? [led.sysfs] : [])])));
</script>

<div class="panel">
  <div class="panel-h" style="flex-wrap:wrap">
    <h2>{led.name || led.sysfs || led.id}</h2>
    <div style="display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap">
      <span class="statechip {led.trigger === 'none' && !led.defaultOn ? 'st-sched' : 'st-ok'}">
        {led.trigger === 'none' ? (led.defaultOn ? 'Always On' : 'Off') : led.trigger}
      </span>
      {#if led.sysfs}<span class="sub mono">{led.sysfs}</span>{/if}
    </div>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">Name</div>
      <div class="ctl"><input type="text" bind:value={led.name} disabled={locked} /></div>
    </div>

    <div class="form-row">
      <div class="lbl">LED Name<Help text="Physical LED under /sys/class/leds/." /></div>
      <div class="ctl">
        {#if sysfsChoices.length}
          <select
            class="mono"
            bind:value={led.sysfs}
            onchange={onSysfsChange}
            disabled={locked}
            style="width:min(280px,100%);min-width:0"
          >
            {#each choices as s (s)}
              <option value={s}>{s}</option>
            {/each}
          </select>
        {:else}
          <input type="text" class="mono" bind:value={led.sysfs} disabled={locked} />
        {/if}
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">Default state</div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={led.defaultOn} disabled={locked} />
          <span class="track"></span><span class="knob"></span>
        </label>
        <span class="hint">{led.defaultOn ? 'On' : 'Off'}</span>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">Trigger</div>
      <div class="ctl">
        <select bind:value={led.trigger} disabled={locked}>
          {#each led.triggers as tr (tr.value)}<option value={tr.value}>{tr.label}</option>{/each}
          {#if !led.triggers.some((x) => x.value === led.trigger)}
            <option value={led.trigger}>{led.trigger}</option>
          {/if}
        </select>
      </div>
    </div>

    {#if led.trigger === 'netdev'}
      <div class="form-row">
        <div class="lbl">
          Interval<Help text="LED flash duration in milliseconds (optional, LuCI default is 50 ms)." />
        </div>
        <div class="ctl">
          <input
            type="number"
            min="10"
            max="60000"
            bind:value={led.interval}
            placeholder="50"
            style="width:110px"
            disabled={locked}
          />
          <span class="hint">ms</span>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Device</div>
        <div class="ctl">
          <LedDeviceSelect
            bind:value={led.dev}
            options={netDevices}
            disabled={locked}
            ariaLabel="Network device for {led.name || led.id}"
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Trigger Mode</div>
        <div class="ctl">
          <LedModeDropdown
            modes={led.mode}
            open={openModeMenu === led.id}
            disabled={locked}
            groupLabel="Trigger Mode for {led.name}"
            onToggleOpen={() => (openModeMenu = openModeMenu === led.id ? null : led.id)}
            onToggle={(m) => (led.mode = toggleMode(led.mode, m))}
          />
        </div>
      </div>
    {:else if led.trigger === 'timer'}
      <div class="form-row">
        <div class="lbl">Blink timing (ms)</div>
        <div class="ctl">
          <span class="hint">On</span>
          <input
            type="number"
            min="1"
            max="60000"
            bind:value={led.delayon}
            style="width:92px"
            disabled={locked}
            aria-label="Blink on delay in milliseconds"
          />
          <span class="hint">Off</span>
          <input
            type="number"
            min="1"
            max="60000"
            bind:value={led.delayoff}
            style="width:92px"
            disabled={locked}
            aria-label="Blink off delay in milliseconds"
          />
          <span class="hint">ms</span>
        </div>
      </div>
    {/if}

    {#if !$session.readOnly}
      <div class="form-actions" style="justify-content:space-between">
        <button class="btn sm danger" type="button" onclick={onDelete} disabled={busy}>Delete</button>
        <button class="btn sm primary" type="button" onclick={onSave} disabled={busy || !rowDirty}>
          {rowDirty ? 'Save changes' : 'Saved'}
        </button>
      </div>
    {/if}
  </div>
</div>
