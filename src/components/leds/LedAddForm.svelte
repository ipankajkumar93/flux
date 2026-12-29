<script lang="ts">
  import { tr } from '../../lib/i18n';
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

<div class="panel u-max-w-820 u-mb-18">
  <div class="panel-h"><h2>{tr('ledAddForm.addLedConfigurationRule', 'Add LED Configuration Rule')}</h2></div>
  <div class="panel-b">
    {#if availableHints.length}
      <div class="form-row">
        <div class="lbl">
          {tr('ledAddForm.detectedBoardLeds', 'Detected board LEDs')}<Help
            text={tr(
              'ledAddForm.ledSysfsIdentifiersReportedBy',
              "LED sysfs identifiers reported by your router's board definition."
            )}
          />
        </div>
        <div class="ctl u-flex-wrap u-gap-6">
          {#each availableHints as h, i (i)}
            <button class="btn sm" type="button" onclick={() => onApplyHint(h)} disabled={busy}>
              {h.name} ({h.sysfs})
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <div class="form-row">
      <div class="lbl">
        {tr('common.name', 'Name')}<Help
          text={tr(
            'ledAddForm.friendlyLabelForThisIndicator',
            'Friendly label for this indicator LED (e.g. WAN, Power, Status).'
          )}
        />
      </div>
      <div class="ctl">
        <input
          type="text"
          bind:value={draft.name}
          placeholder={tr('ledAddForm.eGWan', 'e.g. WAN')}
          class="u-w-min-280-100p u-min-w-0"
        />
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('ledAddForm.ledName', 'LED Name')}<Help
          text={tr(
            'ledAddForm.physicalLedDiscoveredByThe',
            'Physical LED discovered by the router under /sys/class/leds/.'
          )}
        />
      </div>
      <div class="ctl">
        {#if sysfsChoices.length}
          <select class="mono u-w-min-300-100p u-min-w-0" bind:value={draft.sysfs} onchange={onSysfsChange}>
            {#each sysfsChoices as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        {:else}
          <input
            type="text"
            class="mono u-w-min-300-100p u-min-w-0"
            bind:value={draft.sysfs}
            placeholder={tr('ledAddForm.eGBlueStatus', 'e.g. blue:status')}
          />
        {/if}
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('ledAddForm.defaultState', 'Default state')}<Help
          text={tr('ledAddForm.whetherTheLedStartsOn', 'Whether the LED starts On or Off before events occur.')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={draft.defaultOn} /><span class="track"></span><span class="knob"></span>
        </label>
        <span class="hint">{draft.defaultOn ? tr('common.on', 'On') : tr('common.off', 'Off')}</span>
      </div>
    </div>

    <div class="form-row">
      <div class="lbl">
        {tr('ledAddForm.trigger', 'Trigger')}<Help
          text={tr(
            'ledAddForm.kernelEventThatDrivesThis',
            "Kernel event that drives this LED (populated from the selected LED's supported triggers)."
          )}
        />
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
          {tr('ledAddForm.interval', 'Interval')}<Help
            text={tr(
              'ledAddForm.ledFlashDurationInMilliseconds',
              'LED flash duration in milliseconds (optional, LuCI default is 50 ms).'
            )}
          />
        </div>
        <div class="ctl">
          <input type="number" min="10" max="60000" bind:value={draft.interval} placeholder="50" class="u-w-110" />
          <span class="hint">{tr('ledAddForm.ms', 'ms')}</span>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.device', 'Device')}</div>
        <div class="ctl">
          <LedDeviceSelect
            bind:value={draft.dev}
            options={netDevices}
            ariaLabel={tr('ledAddForm.deviceForNewLedRule', 'Device for new LED rule')}
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          {tr('ledAddForm.triggerMode', 'Trigger Mode')}<Help
            text={tr(
              'ledAddForm.linkLinkSpeedDuplexAnd',
              'Link, link speed, duplex, and TX/RX events that illuminate or blink this LED.'
            )}
          />
        </div>
        <div class="ctl">
          <LedModeDropdown
            modes={draft.mode}
            open={openModeMenu === '__new__'}
            groupLabel={tr('ledAddForm.triggerMode', 'Trigger Mode')}
            onToggleOpen={() => (openModeMenu = openModeMenu === '__new__' ? null : '__new__')}
            onToggle={(m) => (draft.mode = toggleMode(draft.mode, m))}
          />
        </div>
      </div>
    {:else if draft.trigger === 'timer'}
      <div class="form-row">
        <div class="lbl">
          {tr('ledAddForm.blinkTimingMs', 'Blink timing (ms)')}<Help
            text={tr('ledAddForm.millisecondsTheLedStaysLit', 'Milliseconds the LED stays lit (On) and dark (Off).')}
          />
        </div>
        <div class="ctl">
          <label class="hint" for="new-delay-on">{tr('common.on', 'On')}</label>
          <input id="new-delay-on" type="number" min="1" max="60000" bind:value={draft.delayOn} class="u-w-100" />
          <label class="hint" for="new-delay-off">{tr('common.off', 'Off')}</label>
          <input id="new-delay-off" type="number" min="1" max="60000" bind:value={draft.delayOff} class="u-w-100" />
          <span class="hint">{tr('ledAddForm.ms', 'ms')}</span>
        </div>
      </div>
    {/if}

    <div class="form-actions">
      <button class="btn" type="button" onclick={onCancel} disabled={busy}>{tr('common.cancel', 'Cancel')}</button>
      <button class="btn primary" type="button" onclick={onCreate} disabled={busy || !draft.sysfs.trim()}>
        {tr('ledAddForm.addLedRule', 'Add LED rule')}
      </button>
    </div>
  </div>
</div>
