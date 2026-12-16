<script lang="ts">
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

  const PICKED =
    'border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);background:var(--accent-soft);color:var(--accent-deep)';
  function enterSaves(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      onSave();
    }
  }
</script>

<div class="panel" style="max-width:740px;margin-bottom:18px">
  <div class="panel-h"><h2>{editing ? tr('pfForm.editPortForward', 'Edit port forward') : tr('pfForm.openAccess', 'Open access')}</h2></div>
  <div class="panel-b">
    {#if !editing}
      <p style="margin:0 0 10px;color:var(--ink-dim);font-size:13px">{tr('pfForm.pickAnAppPresetOr', 'Pick an app preset or Custom:')}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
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
          style="width:min(280px,100%);min-width:0"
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
          class="mono"
          aria-label={tr('pfForm.targetDeviceIp', 'Target device IP')}
          bind:value={form.destIp}
          placeholder="192.168.1.x"
          style="width:min(180px,100%);min-width:0"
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
          class="mono"
          aria-label={tr('pfForm.externalPort', 'External port')}
          bind:value={form.port}
          placeholder={tr('pfForm.externalEG443', 'External (e.g. 443)')}
          style="flex:0 1 110px;min-width:84px"
          onkeydown={enterSaves}
        />
        <span class="hint">→</span>
        <input
          type="text"
          class="mono"
          aria-label={tr('pfForm.internalPort', 'Internal port')}
          bind:value={form.destPort}
          placeholder={tr('pfForm.internal', 'Internal')}
          style="flex:0 1 110px;min-width:84px"
          onkeydown={enterSaves}
        />
        <select aria-label={tr('pfForm.protocol', 'Protocol')} bind:value={form.proto}>
          <option value="tcp">TCP</option><option value="udp">UDP</option><option value="tcp udp">TCP/UDP</option>
        </select>
      </div>
    </div>
    <details class="adv" style="margin-top:4px">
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
        <div class="form-row" style="border:0">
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
