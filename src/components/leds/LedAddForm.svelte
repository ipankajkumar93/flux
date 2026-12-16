<script lang="ts">
  // "Add LED Configuration Rule" form. The draft lives on the page so it survives closing the form.
  import { toggleMode, type LedDraft } from '../../lib/ledsView';
  import { LED_TRIGGERS, type LedNetDeviceOption, type SysfsLedInfo } from '../../lib/system';
  import Help from '../Help.svelte';
  import LedDeviceSelect from '../LedDeviceSelect.svelte';
  import LedModeDropdown from './LedModeDropdown.svelte';

  interface Props {
    draft: LedDraft;
    openModeMenu: string | null;
    hwMap: Map<string, SysfsLedInfo>;
    sysfsChoices: string[];
    availableHints: { name: string; sysfs: string }[];
    netDevices: LedNetDeviceOption[];
    busy: boolean;
    onSysfsChange: () => void;
    onApplyHint: (h: { name: string; sysfs: string }) => void;
    onCancel: () => void;
    onCreate: () => void;
  }
  let {
    draft = $bindable(),
    openModeMenu = $bindable(),
    hwMap,
    sysfsChoices,
    availableHints,
    netDevices,
    busy,
    onSysfsChange,
    onApplyHint,
    onCancel,
    onCreate
  }: Props = $props();

  const triggers = $derived(hwMap.get(draft.sysfs)?.triggers ?? LED_TRIGGERS);
</script>

<div class="panel" style="max-width:820px;margin-bottom:18px">
  <div class="panel-h"><h2>Add LED Configuration Rule</h2></div>
  <div class="panel-b">
    {#if availableHints.length}
      <div class="form-row">
        <div class="lbl">
          Detected board LEDs<Help text="LED sysfs identifiers reported by your router's board definition." />
        </div>
        <div class="ctl" style="flex-wrap:wrap;gap:6px">
          {#each availableHints as h, i (i)}
            <button class="btn sm" type="button" onclick={() => onApplyHint(h)} disabled={busy}>
              {h.name} ({h.sysfs})
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <div class="form-row">
      <div class="lbl">Name<Help text="Friendly label for this indicator LED (e.g. WAN, Power, Status)." /></div>
      <div class="ctl">
        <input type="text" bind:value={draft.name} placeholder="e.g. WAN" style="width:min(280px,100%);min-width:0" />
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">LED Name<Help text="Physical LED discovered by the router under /sys/class/leds/." /></div>
      <div class="ctl">
        {#if sysfsChoices.length}
          <select
            class="mono"
            bind:value={draft.sysfs}
            onchange={onSysfsChange}
            style="width:min(300px,100%);min-width:0"
          >
            {#each sysfsChoices as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        {:else}
          <input
            type="text"
            class="mono"
            bind:value={draft.sysfs}
            placeholder="e.g. blue:status"
            style="width:min(300px,100%);min-width:0"
          />
        {/if}
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">Default state<Help text="Whether the LED starts On or Off before events occur." /></div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.defaultOn} /><span class="track"></span><span class="knob"></span>
        </label>
        <span class="hint">{draft.defaultOn ? 'On' : 'Off'}</span>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        Trigger<Help text="Kernel event that drives this LED (populated from the selected LED's supported triggers)." />
      </div>
      <div class="ctl">
        <select bind:value={draft.trigger}>
          {#each triggers as tr (tr.value)}<option value={tr.value}>{tr.label}</option>{/each}
        </select>
      </div>
    </div>

    {#if draft.trigger === 'netdev'}
      <div class="form-row">
        <div class="lbl">
          Interval<Help text="LED flash duration in milliseconds (optional, LuCI default is 50 ms)." />
        </div>
        <div class="ctl">
          <input type="number" min="10" max="60000" bind:value={draft.interval} placeholder="50" style="width:110px" />
          <span class="hint">ms</span>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Device</div>
        <div class="ctl">
          <LedDeviceSelect bind:value={draft.dev} options={netDevices} ariaLabel="Device for new LED rule" />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          Trigger Mode<Help text="Link, link speed, duplex, and TX/RX events that illuminate or blink this LED." />
        </div>
        <div class="ctl">
          <LedModeDropdown
            modes={draft.mode}
            open={openModeMenu === '__new__'}
            groupLabel="Trigger Mode"
            onToggleOpen={() => (openModeMenu = openModeMenu === '__new__' ? null : '__new__')}
            onToggle={(m) => (draft.mode = toggleMode(draft.mode, m))}
          />
        </div>
      </div>
    {:else if draft.trigger === 'timer'}
      <div class="form-row">
        <div class="lbl">Blink timing (ms)<Help text="Milliseconds the LED stays lit (On) and dark (Off)." /></div>
        <div class="ctl">
          <label class="hint" for="new-delay-on">On</label>
          <input id="new-delay-on" type="number" min="1" max="60000" bind:value={draft.delayOn} style="width:100px" />
          <label class="hint" for="new-delay-off">Off</label>
          <input id="new-delay-off" type="number" min="1" max="60000" bind:value={draft.delayOff} style="width:100px" />
          <span class="hint">ms</span>
        </div>
      </div>
    {/if}

    <div class="form-actions">
      <button class="btn" type="button" onclick={onCancel} disabled={busy}>Cancel</button>
      <button class="btn primary" type="button" onclick={onCreate} disabled={busy || !draft.sysfs.trim()}>
        Add LED rule
      </button>
    </div>
  </div>
</div>
