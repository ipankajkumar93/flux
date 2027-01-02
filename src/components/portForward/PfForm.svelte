<script lang="ts">
  import { untrack } from 'svelte';
  import { tr } from '../../lib/i18n';
  // Open access / edit form: preset chips, rule name, target device, ports, protocol, advanced.
  import type { Client } from '../../lib/net';
  import { PF_PRESETS, withPreset, type PfForm } from '../../lib/portForwardView';
  import Help from '../Help.svelte';

  interface Props {
    form: PfForm;
    editing: boolean;
    clients: Client[];
    busy: boolean;
    onSave: () => void;
    onCancel: () => void;
  }
  let { form = $bindable(), editing, clients, busy, onSave, onCancel }: Props = $props();
  // Open Advanced options automatically when editing a rule that already sets them, without snapping shut while typing.
  let advOpen = $state(untrack(() => editing && Boolean(form.srcIp.trim() || !form.reflection)));

  const PICKED =
    'border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);background:var(--accent-soft);color:var(--accent-deep)';
  function enterSaves(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      onSave();
    }
  }
</script>

<div class="panel u-max-w-740 u-mb-18">
  <div class="panel-h"><h2>{editing ? tr('pfForm.editPortForward', 'Edit port forward') : tr('pfForm.openAccess', 'Open access')}</h2></div>
  <div class="panel-b">
    {#if !editing}
      <p class="u-m-0-0-10 u-c-ink-dim u-fs-13">{tr('pfForm.pickAnAppPresetOr', 'Pick an app preset or Custom:')}</p>
      <div class="u-flex u-gap-8 u-flex-wrap u-mb-14">
        {#each PF_PRESETS as p (p.id)}
          <button
            class="btn sm"
            style={form.preset === p.id ? PICKED : ''}
            onclick={() => (form = withPreset(form, p))}
          >
            {p.label}
          </button>
        {/each}
      </div>
    {/if}
    <div class="form-row">
      <div class="lbl">{tr('pfForm.ruleName', 'Rule name')}</div>
      <div class="ctl">
        <input
          type="text"
          aria-label={tr('pfForm.ruleName', 'Rule name')}
          bind:value={form.name}
          class="u-w-min-280-100p u-min-w-0"
          onkeydown={enterSaves}
        />
      </div>
    </div>
    <div class="form-row">
      <div class="lbl">{tr('pfForm.targetDevice', 'Target device')}<Help text={tr('pfForm.theLocalDeviceReceivingIncoming', 'The local device receiving incoming connections.')} /></div>
      <div class="ctl">
        <select aria-label={tr('pfForm.targetDevice', 'Target device')} bind:value={form.destIp}>
          <option value="">{tr('pfForm.chooseADevice', 'Choose a device…')}</option>{#each clients as c, i (i)}<option value={c.ip}>
              {c.name} ({c.ip})
            </option>{/each}
        </select>
        <span class="hint">{tr('common.or', 'or')}</span><input
          type="text"
          class="mono u-w-min-180-100p u-min-w-0"
          aria-label={tr('pfForm.targetDeviceIp', 'Target device IP')}
          bind:value={form.destIp}
          placeholder="192.168.1.x"
          onkeydown={enterSaves}
        />
      </div>
    </div>
    <div class="form-row">
      <div class="lbl">
        {tr('pfForm.externalInternalPort', 'External → Internal port')}<Help
          text={tr('pfForm.externalPortIsWhatThe', 'External port is what the internet connects to; internal port is what the device listens on (usually the same).')}
        />
      </div>
      <div class="ctl">
        <input
          type="text"
          class="mono u-flex-0-1-110 u-min-w-84"
          aria-label={tr('pfForm.externalPort', 'External port')}
          bind:value={form.port}
          placeholder={tr('pfForm.externalEG443', 'External (e.g. 443)')}
          onkeydown={enterSaves}
        />
        <span class="hint">→</span>
        <input
          type="text"
          class="mono u-flex-0-1-110 u-min-w-84"
          aria-label={tr('pfForm.internalPort', 'Internal port')}
          bind:value={form.destPort}
          placeholder={tr('pfForm.internal', 'Internal')}
          onkeydown={enterSaves}
        />
        <select aria-label={tr('pfForm.protocol', 'Protocol')} bind:value={form.proto}>
          <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp udp">TCP/UDP</option>
        </select>
      </div>
    </div>
    <details class="adv u-mt-4" bind:open={advOpen}>
      <summary>{tr('pfForm.advancedOptions', 'Advanced options')}</summary>
      <div class="advb">
        <div class="form-row">
          <div class="lbl">
            {tr('pfForm.allowOnlyFromIp', 'Allow only from IP')}<Help text={tr('pfForm.optionalRestrictAccessSoOnly', 'Optional: restrict access so only a specific remote IP can connect.')} />
          </div>
          <div class="ctl">
            <input
              type="text"
              aria-label={tr('pfForm.allowOnlyFromIp', 'Allow only from IP')}
              class="mono"
              bind:value={form.srcIp}
              placeholder={tr('pfForm.anyoneOptional', 'Anyone (optional)')}
              onkeydown={enterSaves}
            />
          </div>
        </div>
        <div class="form-row u-border-0">
          <div class="lbl">
            {tr('pfForm.natLoopbackReflection', 'NAT Loopback (Reflection)')}<Help
              text={tr('pfForm.letsDevicesInsideYourHome', 'Lets devices inside your home reach your public IP/domain using this forward.')}
            />
          </div>
          <div class="ctl">
            <label class="toggle">
              <input type="checkbox" aria-label={tr('pfForm.natLoopback', 'NAT loopback')} bind:checked={form.reflection} /><span class="track"
              ></span><span class="knob"></span>
            </label>
          </div>
        </div>
      </div>
    </details>
    <div class="form-actions">
      <button class="btn" onclick={onCancel}>{tr('common.cancel', 'Cancel')}</button><button
        class="btn primary"
        onclick={onSave}
        disabled={busy}
      >
        {editing ? tr('pfForm.saveChanges', 'Save changes') : tr('pfForm.openAccess', 'Open access')}
      </button>
    </div>
  </div>
</div>
