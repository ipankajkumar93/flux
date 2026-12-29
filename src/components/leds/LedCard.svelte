<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One LED rule, edited in place; Save writes it, Delete asks first (on the page).
  import { session } from '../../lib/stores';
  import { toggleMode } from '../../lib/ledsView';
  import type { LedCfg, LedNetDeviceOption } from '../../lib/system';
  import Help from '../Help.svelte';
  import LedDeviceSelect from '../LedDeviceSelect.svelte';
  import LedModeDropdown from './LedModeDropdown.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    led: LedCfg;
    openModeMenu: string | null;
    rowDirty: boolean;
    /** The internet status light uses this LED, so the rule waits. */
    taken?: boolean;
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
    taken = false,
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
  <div class="panel-h u-flex-wrap">
    <h2>{led.name || led.sysfs || led.id}</h2>
    <div class="u-flex u-items-center u-gap-6 u-ml-auto u-flex-wrap">
      <span class="statechip {led.trigger === 'none' && !led.defaultOn ? 'st-sched' : 'st-ok'}">
        {led.trigger === 'none'
          ? led.defaultOn
            ? tr('ledCard.alwaysOn', 'Always On')
            : tr('common.off', 'Off')
          : led.trigger}
      </span>
      {#if led.sysfs}<span class="sub mono">{led.sysfs}</span>{/if}
    </div>
  </div>
  <div class="panel-b">
    {#if taken}
      <p class="hint u-m-0-0-8">
        {tr(
          'ledCard.taken',
          'Paused: the internet status light uses this LED. The rule comes back when you turn that off.'
        )}
      </p>
    {/if}
    <div class="form-row">
      <div class="lbl">{tr('common.name', 'Name')}</div>
      <div class="ctl"><input type="text" bind:value={led.name} disabled={locked} /></div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('ledCard.ledName', 'LED Name')}<Help
          text={tr('ledCard.physicalLedUnderSysClass', 'Physical LED under /sys/class/leds/.')}
        />
      </div>
      <div class="ctl">
        {#if sysfsChoices.length}
          <select
            class="mono u-w-min-280-100p u-min-w-0"
            bind:value={led.sysfs}
            onchange={onSysfsChange}
            disabled={locked}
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
      <div class="lbl">{tr('ledCard.defaultState', 'Default state')}</div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={led.defaultOn} disabled={locked} />
          <span class="track"></span><span class="knob"></span>
        </label>
        <span class="hint">{led.defaultOn ? tr('common.on', 'On') : tr('common.off', 'Off')}</span>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">{tr('ledCard.trigger', 'Trigger')}</div>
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
          {tr('ledCard.interval', 'Interval')}<Help
            text={tr(
              'ledCard.ledFlashDurationInMilliseconds',
              'LED flash duration in milliseconds (optional, LuCI default is 50 ms).'
            )}
          />
        </div>
        <div class="ctl">
          <input
            type="number"
            min="10"
            max="60000"
            bind:value={led.interval}
            placeholder="50"
            class="u-w-110"
            disabled={locked}
          />
          <span class="hint">{tr('ledCard.ms', 'ms')}</span>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.device', 'Device')}</div>
        <div class="ctl">
          <LedDeviceSelect
            bind:value={led.dev}
            options={netDevices}
            disabled={locked}
            ariaLabel={tr('ledCard.networkDeviceFor', 'Network device for {id}', { id: led.name || led.id })}
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('ledCard.triggerMode', 'Trigger Mode')}</div>
        <div class="ctl">
          <LedModeDropdown
            modes={led.mode}
            open={openModeMenu === led.id}
            disabled={locked}
            groupLabel={tr('ledCard.triggerModeFor', 'Trigger Mode for {name}', { name: led.name })}
            onToggleOpen={() => (openModeMenu = openModeMenu === led.id ? null : led.id)}
            onToggle={(m) => (led.mode = toggleMode(led.mode, m))}
          />
        </div>
      </div>
    {:else if led.trigger === 'timer'}
      <div class="form-row">
        <div class="lbl">{tr('ledCard.blinkTimingMs', 'Blink timing (ms)')}</div>
        <div class="ctl">
          <span class="hint">{tr('common.on', 'On')}</span>
          <input
            type="number"
            min="1"
            max="60000"
            bind:value={led.delayon}
            class="u-w-92"
            disabled={locked}
            aria-label={tr('ledCard.blinkOnDelayInMilliseconds', 'Blink on delay in milliseconds')}
          />
          <span class="hint">{tr('common.off', 'Off')}</span>
          <input
            type="number"
            min="1"
            max="60000"
            bind:value={led.delayoff}
            class="u-w-92"
            disabled={locked}
            aria-label={tr('ledCard.blinkOffDelayInMilliseconds', 'Blink off delay in milliseconds')}
          />
          <span class="hint">{tr('ledCard.ms', 'ms')}</span>
        </div>
      </div>
    {/if}

    {#if !$session.readOnly}
      <div class="form-actions u-justify-space-between">
        <button class="btn sm danger" type="button" onclick={onDelete} disabled={busy}>
          <Icon name="i-trash" size={14} />
          {tr('common.delete', 'Delete')}
        </button>
        <button class="btn sm primary" type="button" onclick={onSave} disabled={busy || !rowDirty}>
          {rowDirty ? tr('ledCard.saveChanges', 'Save changes') : tr('ledCard.saved', 'Saved')}
        </button>
      </div>
    {/if}
  </div>
</div>
