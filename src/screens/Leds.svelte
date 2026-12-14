<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import LedDeviceSelect from '../components/LedDeviceSelect.svelte';
  import {
    loadLeds, loadHardwareLeds, loadLedSysfsHints, loadLedNetDevices, saveLed, addLed, deleteLed, setAllLeds,
    LED_TRIGGERS, NETDEV_MODE_OPTIONS, type LedCfg, type NetdevMode, type SysfsLedInfo, type LedNetDeviceOption
  } from '../lib/system';
  import { isIntIn } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let leds: LedCfg[] = [];
  let hwLeds: SysfsLedInfo[] = [];
  let origMap: Record<string, string> = {};
  let boardHints: { name: string; sysfs: string }[] = [];
  let netDevices: LedNetDeviceOption[] = [];
  let loading = true;
  let error = '';
  let busy = false;
  let deleteTarget: LedCfg | null = null;

  // New LED rule form
  let showAdd = false;
  let newName = '';
  let newSysfs = '';
  let newTrigger = 'default-on';
  let newDefaultOn = true;
  let newDev = 'br-lan';
  let newInterval = '';
  let newMode: NetdevMode[] = [];
  let newDelayOn = '500';
  let newDelayOff = '500';
  let openModeMenu: string | null = null;

  const MODE_LABEL_MAP = new Map(NETDEV_MODE_OPTIONS.map((m) => [m.value, m.label]));

  function formatModeSummary(modes: NetdevMode[]): string {
    if (!modes.length) return '-- Please choose --';
    const labels = modes.map((m) => MODE_LABEL_MAP.get(m) ?? m);
    if (labels.length <= 2) return labels.join(', ');
    return `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
  }

  function onDocClick(e: MouseEvent) {
    if (!openModeMenu) return;
    const el = e.target as HTMLElement | null;
    if (!el?.closest?.('.mode-dd')) openModeMenu = null;
  }

  const snapshot = (l: LedCfg) =>
    JSON.stringify({ name: l.name, sysfs: l.sysfs, trigger: l.trigger, defaultOn: l.defaultOn, dev: l.dev, interval: l.interval, mode: l.mode, delayon: l.delayon, delayoff: l.delayoff });

  async function load() {
    loading = true;
    try {
      const [list, hwList, hints, devs] = await Promise.all([
        loadLeds(),
        loadHardwareLeds(),
        loadLedSysfsHints().catch(() => []),
        loadLedNetDevices().catch(() => [])
      ]);
      leds = list;
      hwLeds = hwList;
      origMap = Object.fromEntries(list.map((l) => [l.id, snapshot(l)]));
      boardHints = hints;
      netDevices = devs;
      if (netDevices.length && !netDevices.some((d) => d.value === newDev)) newDev = netDevices[0]!.value; // length checked just before
      const firstChoices = Array.from(new Set([
        ...hwList.map((h) => h.sysfs),
        ...hints.map((h) => h.sysfs),
        ...list.map((l) => l.sysfs).filter(Boolean)
      ])).sort((a, b) => a.localeCompare(b));
      if (!newSysfs && firstChoices.length) {
        newSysfs = firstChoices[0]!; // length checked just before
        const firstHw = hwList.find((h) => h.sysfs === newSysfs);
        if (firstHw?.triggers.length && !firstHw.triggers.some((t) => t.value === newTrigger)) {
          newTrigger = firstHw.triggers.some((t) => t.value === firstHw.activeTrigger)
            ? firstHw.activeTrigger
            : firstHw.triggers[0]!.value; // triggers.length checked above
        }
      }
      error = '';
    } catch {
      error = 'Could not read LED configuration from the router.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  $: hwMap = new Map(hwLeds.map((h) => [h.sysfs, h]));
  $: sysfsChoices = Array.from(new Set([
    ...hwLeds.map((h) => h.sysfs),
    ...boardHints.map((h) => h.sysfs),
    ...leds.map((l) => l.sysfs).filter(Boolean)
  ])).sort((a, b) => a.localeCompare(b));
  $: newTriggers = hwMap.get(newSysfs)?.triggers ?? LED_TRIGGERS;
  $: availableHints = boardHints.filter((h) => !leds.some((l) => l.sysfs === h.sysfs));
  $: dirtyLeds = leds.filter((l) => origMap[l.id] && snapshot(l) !== origMap[l.id]);

  function syncNewTriggerForSysfs(sysfs: string) {
    const hw = hwMap.get(sysfs);
    const opts = hw?.triggers;
    if (opts?.length && !opts.some((t) => t.value === newTrigger)) {
      newTrigger = opts.some((t) => t.value === hw?.activeTrigger) ? hw!.activeTrigger : opts[0]!.value; // opts.length checked above
    }
  }

  function onLedSysfsChange(led: LedCfg) {
    const hw = hwMap.get(led.sysfs);
    if (hw) {
      led.triggers = hw.triggers;
      if (!hw.triggers.some((t) => t.value === led.trigger)) {
        led.trigger = hw.triggers.some((t) => t.value === hw.activeTrigger)
          ? hw.activeTrigger
          : (hw.triggers[0]?.value || 'default-on');
      }
      leds = leds;
    }
  }

  function toggleLedMode(led: LedCfg, m: NetdevMode) {
    const has = led.mode.includes(m);
    led.mode = has ? led.mode.filter((x) => x !== m) : [...led.mode, m];
    leds = leds;
  }

  function toggleNewMode(m: NetdevMode) {
    const has = newMode.includes(m);
    newMode = has ? newMode.filter((x) => x !== m) : [...newMode, m];
  }

  function validateLedFields(name: string, sysfs: string, trigger: string, dev: string, interval: string, delayon: string, delayoff: string): string {
    if (!name.trim() && !sysfs.trim()) return 'Enter a name or sysfs LED identifier.';
    if (sysfs.trim() && !/^[a-zA-Z0-9:._-]+$/.test(sysfs.trim())) {
      return 'Sysfs LED name may only contain letters, numbers, :, ., _, and -.';
    }
    if (trigger === 'netdev') {
      if (interval.trim() && !isIntIn(interval, 10, 60000)) {
        return 'Interval must be between 10 and 60000 ms (or leave blank for default).';
      }
    }
    if (trigger === 'timer') {
      if (!isIntIn(delayon, 1, 60000) || !isIntIn(delayoff, 1, 60000)) {
        return 'Blink timer delays must be between 1 and 60000 ms.';
      }
    }
    return '';
  }

  async function saveSingle(led: LedCfg): Promise<boolean> {
    const bad = validateLedFields(led.name, led.sysfs, led.trigger, led.dev, led.interval, led.delayon, led.delayoff);
    if (bad) { toast(bad, 'error'); return false; }
    busy = true;
    try {
      await saveLed(led);
      toast(`LED "${led.name || led.sysfs}" updated`);
      await load();
      return true;
    } catch (e: any) {
      toast(e?.message || `Could not save LED "${led.name}"`, 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function toggleAll(on: boolean) {
    busy = true;
    try {
      await setAllLeds(on);
      toast(on ? 'Status LEDs turned on' : 'Status LEDs turned off (Night mode)');
      await load();
    } catch {
      toast('Could not update LEDs', 'error');
    } finally {
      busy = false;
    }
  }

  async function createLed() {
    const bad = validateLedFields(newName, newSysfs, newTrigger, newDev, newInterval, newDelayOn, newDelayOff);
    if (bad || !newSysfs.trim()) {
      toast(bad || 'Enter a sysfs LED identifier (e.g. blue:status).', 'error');
      return;
    }
    busy = true;
    try {
      await addLed({
        name: newName.trim() || newSysfs.trim(),
        sysfs: newSysfs.trim(),
        trigger: newTrigger,
        defaultOn: newDefaultOn,
        dev: newDev,
        interval: newInterval,
        mode: newMode,
        delayon: newDelayOn,
        delayoff: newDelayOff
      });
      toast(`LED rule "${newName.trim() || newSysfs.trim()}" added`);
      newName = '';
      newSysfs = '';
      newInterval = '';
      newMode = [];
      showAdd = false;
      await load();
    } catch (e: any) {
      toast(e?.message || 'Could not add LED rule', 'error');
    } finally {
      busy = false;
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    deleteTarget = null;
    busy = true;
    try {
      await deleteLed(target.id);
      toast(`Removed LED rule "${target.name}"`, 'info');
      await load();
    } catch {
      toast(`Could not remove LED rule "${target.name}"`, 'error');
    } finally {
      busy = false;
    }
  }

  function applyBoardHint(h: { name: string; sysfs: string }) {
    newName = h.name;
    newSysfs = h.sysfs;
    syncNewTriggerForSysfs(h.sysfs);
    showAdd = true;
  }

  onDestroy(registerUnsavedGuard({
    label: 'LED configuration',
    isDirty: () => !$session.readOnly && dirtyLeds.length > 0,
    save: async () => {
      for (const l of dirtyLeds) {
        if (!(await saveSingle(l))) return false;
      }
      return true;
    },
    discard: () => { void load(); }
  }));
</script>

<svelte:window on:click={onDocClick} on:keydown={(e) => { if (e.key === 'Escape') openModeMenu = null; }} />

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Control router indicator LEDs, Night Mode, network activity triggers, and blink timers.</p>
  </div>
  {#if !$session.readOnly}
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      {#if leds.length}
        <button class="btn" type="button" on:click={() => toggleAll(false)} disabled={busy}>Turn all LEDs off</button>
        <button class="btn" type="button" on:click={() => toggleAll(true)} disabled={busy}>Turn LEDs on</button>
      {/if}
      <button class="btn primary" type="button" on:click={() => (showAdd = !showAdd)} disabled={busy}>
        {showAdd ? 'Close form' : '+ Add LED rule'}
      </button>
    </div>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:64px"></div><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  {#if showAdd && !$session.readOnly}
    <div class="panel" style="max-width:820px;margin-bottom:18px">
      <div class="panel-h"><h2>Add LED Configuration Rule</h2></div>
      <div class="panel-b">
        {#if availableHints.length}
          <div class="form-row">
            <div class="lbl">Detected board LEDs<Help text="LED sysfs identifiers reported by your router's board definition." /></div>
            <div class="ctl" style="flex-wrap:wrap;gap:6px">
              {#each availableHints as h}
                <button class="btn sm" type="button" on:click={() => applyBoardHint(h)} disabled={busy}>
                  {h.name} ({h.sysfs})
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <div class="form-row">
          <div class="lbl">Name<Help text="Friendly label for this indicator LED (e.g. WAN, Power, Status)." /></div>
          <div class="ctl"><input type="text" bind:value={newName} placeholder="e.g. WAN" style="width:min(280px,100%);min-width:0" /></div>
        </div>

        <div class="form-row">
          <div class="lbl">LED Name<Help text="Physical LED discovered by the router under /sys/class/leds/." /></div>
          <div class="ctl">
            {#if sysfsChoices.length}
              <select class="mono" bind:value={newSysfs} on:change={() => syncNewTriggerForSysfs(newSysfs)} style="width:min(300px,100%);min-width:0">
                {#each sysfsChoices as s}<option value={s}>{s}</option>{/each}
              </select>
            {:else}
              <input type="text" class="mono" bind:value={newSysfs} placeholder="e.g. blue:status" style="width:min(300px,100%);min-width:0" />
            {/if}
          </div>
        </div>

        <div class="form-row">
          <div class="lbl">Default state<Help text="Whether the LED starts On or Off before events occur." /></div>
          <div class="ctl">
            <label class="toggle"><input type="checkbox" bind:checked={newDefaultOn} /><span class="track"></span><span class="knob"></span></label>
            <span class="hint">{newDefaultOn ? 'On' : 'Off'}</span>
          </div>
        </div>

        <div class="form-row">
          <div class="lbl">Trigger<Help text="Kernel event that drives this LED (populated from the selected LED's supported triggers)." /></div>
          <div class="ctl">
            <select bind:value={newTrigger}>
              {#each newTriggers as tr}<option value={tr.value}>{tr.label}</option>{/each}
            </select>
          </div>
        </div>

        {#if newTrigger === 'netdev'}
          <div class="form-row">
            <div class="lbl">Interval<Help text="LED flash duration in milliseconds (optional, LuCI default is 50 ms)." /></div>
            <div class="ctl">
              <input type="number" min="10" max="60000" bind:value={newInterval} placeholder="50" style="width:110px" />
              <span class="hint">ms</span>
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">Device</div>
            <div class="ctl">
              <LedDeviceSelect bind:value={newDev} options={netDevices} ariaLabel="Device for new LED rule" />
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">Trigger Mode<Help text="Link, link speed, duplex, and TX/RX events that illuminate or blink this LED." /></div>
            <div class="ctl">
              <div class="mode-dd">
                <button
                  type="button"
                  class="mode-btn"
                  aria-expanded={openModeMenu === '__new__'}
                  on:click={() => (openModeMenu = openModeMenu === '__new__' ? null : '__new__')}
                >
                  <span class:muted={!newMode.length}>{formatModeSummary(newMode)}</span>
                  <span aria-hidden="true">▾</span>
                </button>
                {#if openModeMenu === '__new__'}
                  <div class="mode-pop" role="group" aria-label="Trigger Mode">
                    {#each NETDEV_MODE_OPTIONS as m}
                      <label class="mode-opt">
                        <input type="checkbox" checked={newMode.includes(m.value)} on:change={() => toggleNewMode(m.value)} />
                        <span>{m.label}</span>
                      </label>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </div>
        {:else if newTrigger === 'timer'}
          <div class="form-row">
            <div class="lbl">Blink timing (ms)<Help text="Milliseconds the LED stays lit (On) and dark (Off)." /></div>
            <div class="ctl">
              <label class="hint" for="new-delay-on">On</label>
              <input id="new-delay-on" type="number" min="1" max="60000" bind:value={newDelayOn} style="width:100px" />
              <label class="hint" for="new-delay-off">Off</label>
              <input id="new-delay-off" type="number" min="1" max="60000" bind:value={newDelayOff} style="width:100px" />
              <span class="hint">ms</span>
            </div>
          </div>
        {/if}

        <div class="form-actions">
          <button class="btn" type="button" on:click={() => (showAdd = false)} disabled={busy}>Cancel</button>
          <button class="btn primary" type="button" on:click={createLed} disabled={busy || !newSysfs.trim()}>Add LED rule</button>
        </div>
      </div>
    </div>
  {/if}

  {#if !leds.length}
    <div class="panel" style="max-width:820px">
      <div class="panel-b">
        <p style="margin:0 0 8px;font-weight:600">No LED rules yet: the router's lights follow their factory behaviour.</p>
        <p class="hint" style="margin:0">
          {#if $session.readOnly}
            Switch to an administrator account to add or modify LED triggers.
          {:else}
            Press <b>+ Add LED rule</b> to set a light to Always on, Off (Night Mode), Heartbeat, Blink, or Network activity.
          {/if}
        </p>
      </div>
    </div>
  {:else}
    <div class="led-grid">
      {#each leds as led (led.id)}
        {@const rowDirty = origMap[led.id] && snapshot(led) !== origMap[led.id]}
        <div class="panel">
          <div class="panel-h" style="flex-wrap:wrap">
            <h2>{led.name || led.sysfs || led.id}</h2>
            <div style="display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap">
              <span class="statechip {led.trigger === 'none' && !led.defaultOn ? 'st-sched' : 'st-ok'}">{led.trigger === 'none' ? (led.defaultOn ? 'Always On' : 'Off') : led.trigger}</span>
              {#if led.sysfs}<span class="sub mono">{led.sysfs}</span>{/if}
            </div>
          </div>
          <div class="panel-b">
            <div class="form-row">
              <div class="lbl">Name</div>
              <div class="ctl"><input type="text" bind:value={led.name} disabled={$session.readOnly || busy} /></div>
            </div>

            <div class="form-row">
              <div class="lbl">LED Name<Help text="Physical LED under /sys/class/leds/." /></div>
              <div class="ctl">
                {#if sysfsChoices.length}
                  <select class="mono" bind:value={led.sysfs} on:change={() => onLedSysfsChange(led)} disabled={$session.readOnly || busy} style="width:min(280px,100%);min-width:0">
                    {#each Array.from(new Set([...sysfsChoices, ...(led.sysfs ? [led.sysfs] : [])])) as s}
                      <option value={s}>{s}</option>
                    {/each}
                  </select>
                {:else}
                  <input type="text" class="mono" bind:value={led.sysfs} disabled={$session.readOnly || busy} />
                {/if}
              </div>
            </div>

            <div class="form-row">
              <div class="lbl">Default state</div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" bind:checked={led.defaultOn} disabled={$session.readOnly || busy} />
                  <span class="track"></span><span class="knob"></span>
                </label>
                <span class="hint">{led.defaultOn ? 'On' : 'Off'}</span>
              </div>
            </div>

            <div class="form-row">
              <div class="lbl">Trigger</div>
              <div class="ctl">
                <select bind:value={led.trigger} disabled={$session.readOnly || busy}>
                  {#each led.triggers as tr}<option value={tr.value}>{tr.label}</option>{/each}
                  {#if !led.triggers.some((x) => x.value === led.trigger)}
                    <option value={led.trigger}>{led.trigger}</option>
                  {/if}
                </select>
              </div>
            </div>

            {#if led.trigger === 'netdev'}
              <div class="form-row">
                <div class="lbl">Interval<Help text="LED flash duration in milliseconds (optional, LuCI default is 50 ms)." /></div>
                <div class="ctl">
                  <input type="number" min="10" max="60000" bind:value={led.interval} placeholder="50" style="width:110px" disabled={$session.readOnly || busy} />
                  <span class="hint">ms</span>
                </div>
              </div>
              <div class="form-row">
                <div class="lbl">Device</div>
                <div class="ctl">
                  <LedDeviceSelect bind:value={led.dev} options={netDevices} disabled={$session.readOnly || busy} ariaLabel="Network device for {led.name || led.id}" />
                </div>
              </div>
              <div class="form-row">
                <div class="lbl">Trigger Mode</div>
                <div class="ctl">
                  <div class="mode-dd">
                    <button
                      type="button"
                      class="mode-btn"
                      disabled={$session.readOnly || busy}
                      aria-expanded={openModeMenu === led.id}
                      on:click={() => (openModeMenu = openModeMenu === led.id ? null : led.id)}
                    >
                      <span class:muted={!led.mode.length}>{formatModeSummary(led.mode)}</span>
                      <span aria-hidden="true">▾</span>
                    </button>
                    {#if openModeMenu === led.id}
                      <div class="mode-pop" role="group" aria-label="Trigger Mode for {led.name}">
                        {#each NETDEV_MODE_OPTIONS as m}
                          <label class="mode-opt">
                            <input type="checkbox" checked={led.mode.includes(m.value)} on:change={() => toggleLedMode(led, m.value)} disabled={$session.readOnly || busy} />
                            <span>{m.label}</span>
                          </label>
                        {/each}
                      </div>
                    {/if}
                  </div>
                </div>
              </div>
            {:else if led.trigger === 'timer'}
              <div class="form-row">
                <div class="lbl">Blink timing (ms)</div>
                <div class="ctl">
                  <span class="hint">On</span>
                  <input type="number" min="1" max="60000" bind:value={led.delayon} style="width:92px" disabled={$session.readOnly || busy} aria-label="Blink on delay in milliseconds" />
                  <span class="hint">Off</span>
                  <input type="number" min="1" max="60000" bind:value={led.delayoff} style="width:92px" disabled={$session.readOnly || busy} aria-label="Blink off delay in milliseconds" />
                  <span class="hint">ms</span>
                </div>
              </div>
            {/if}

            {#if !$session.readOnly}
              <div class="form-actions" style="justify-content:space-between">
                <button class="btn sm danger" type="button" on:click={() => (deleteTarget = led)} disabled={busy}>Delete</button>
                <button class="btn sm primary" type="button" on:click={() => saveSingle(led)} disabled={busy || !rowDirty}>
                  {rowDirty ? 'Save changes' : 'Saved'}
                </button>
              </div>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <LuciMap maxWidth="820px" rows={[
    { what: 'Add, edit, or delete LED rules, triggers, netdev link/tx/rx modes & timer delays', luci: 'System → LED Configuration', config: '/etc/config/system' }
  ]} />
{/if}

<Modal
  open={!!deleteTarget}
  title="Remove LED rule?"
  message={deleteTarget ? `Remove "${deleteTarget.name}" (${deleteTarget.sysfs || deleteTarget.id}) from /etc/config/system?` : ''}
  confirmLabel="Remove"
  danger={true}
  {busy}
  onCancel={() => (deleteTarget = null)}
  onConfirm={confirmDelete}
/>

<style>
  .led-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: 16px; }
  .mode-dd { position: relative; width: min(280px, 100%); min-width: 0; }
  .mode-btn {
    width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: var(--panel); border: 1px solid var(--line); color: var(--ink);
    border-radius: 10px; padding: 10px 12px; font-size: 14px; font-family: inherit;
    cursor: pointer; text-align: left;
  }
  .mode-btn:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .mode-btn:disabled { background: var(--panel-2); color: var(--muted); cursor: not-allowed; opacity: .75; }
  .mode-btn .muted { color: var(--muted); }
  .mode-pop {
    position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 40;
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    box-shadow: var(--shadow); padding: 6px; max-height: 280px; overflow-y: auto;
    display: grid; gap: 2px;
  }
  .mode-opt {
    display: flex; align-items: center; gap: 9px; padding: 7px 9px; border-radius: 7px;
    font-size: 13.5px; cursor: pointer; color: var(--ink);
  }
  .mode-opt:hover { background: var(--hover-bg); color: var(--hover-ink); }
  .mode-opt input { accent-color: var(--accent); margin: 0; }
</style>
