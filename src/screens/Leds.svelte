<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onDestroy } from 'svelte';
  import { pageMeta, session } from '../lib/stores';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import LedAddForm from '../components/leds/LedAddForm.svelte';
  import InternetLight from '../components/leds/InternetLight.svelte';
  import LedCard from '../components/leds/LedCard.svelte';
  import {
    loadLeds,
    loadHardwareLeds,
    loadLedSysfsHints,
    loadLedNetDevices,
    saveLed,
    addLed,
    deleteLed,
    setAllLeds,
    type LedCfg,
    type SysfsLedInfo,
    type LedNetDeviceOption
  } from '../lib/system';
  import {
    draftAfterLoad,
    emptyLedDraft,
    isLedDirty,
    ledSnapshot,
    sysfsChoicesOf,
    triggerForNew,
    triggerForRule,
    validateLedFields
  } from '../lib/ledsView';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let leds = $state<LedCfg[]>([]);
  let hwLeds = $state<SysfsLedInfo[]>([]);
  let origMap = $state<Record<string, string>>({});
  let boardHints = $state<{ name: string; sysfs: string }[]>([]);
  let netDevices = $state<LedNetDeviceOption[]>([]);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let deleteTarget = $state<LedCfg | null>(null);
  /** The LEDs of the internet status light while it is on; null = off. Set by its card. */
  let lightLeds = $state<string[] | null>(null);
  let lightRev = $state(0);

  // New LED rule form
  let showAdd = $state(false);
  let draft = $state(emptyLedDraft());
  let openModeMenu = $state<string | null>(null);

  function onDocClick(e: MouseEvent) {
    if (!openModeMenu) return;
    const el = e.target as HTMLElement | null;
    if (!el?.closest?.('.mode-dd')) openModeMenu = null;
  }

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
      origMap = Object.fromEntries(list.map((l) => [l.id, ledSnapshot(l)]));
      boardHints = hints;
      netDevices = devs;
      draft = draftAfterLoad(draft, hwList, hints, list, devs);
      error = '';
    } catch {
      error = tr('leds.couldNotReadLedConfiguration', 'Could not read LED configuration from the router.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });

  /** Only after a complete answer: while it loads or when it failed, nothing is known. */
  const noLeds = $derived(!loading && !error && !hwLeds.length);
  const hwMap = $derived(new Map(hwLeds.map((h) => [h.sysfs, h])));
  const sysfsChoices = $derived(sysfsChoicesOf(hwLeds, boardHints, leds));
  const availableHints = $derived(boardHints.filter((h) => !leds.some((l) => l.sysfs === h.sysfs)));
  const dirtyLeds = $derived(leds.filter((l) => isLedDirty(l, origMap)));

  function onLedSysfsChange(led: LedCfg) {
    const hw = hwMap.get(led.sysfs);
    if (hw) {
      led.triggers = hw.triggers;
      led.trigger = triggerForRule(hw, led.trigger);
    }
  }

  async function saveSingle(led: LedCfg): Promise<boolean> {
    const bad = validateLedFields(led);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    busy = true;
    try {
      await saveLed($state.snapshot(led));
      toast(tr('leds.ledUpdated', 'LED "{sysfs}" updated', { sysfs: led.name || led.sysfs }));
      await load();
      return true;
    } catch (e) {
      toast((e instanceof Error && e.message) || `Could not save LED "${led.name}"`, 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function toggleAll(on: boolean) {
    busy = true;
    try {
      await setAllLeds(on);
      lightRev++;
      toast(on ? 'Status LEDs turned on' : 'Status LEDs turned off (Night mode)');
      await load();
    } catch {
      toast(tr('leds.couldNotUpdateLeds', 'Could not update LEDs'), 'error');
    } finally {
      busy = false;
    }
  }

  async function createLed() {
    const d = draft;
    const bad = validateLedFields({ ...d, delayon: d.delayOn, delayoff: d.delayOff });
    if (bad || !d.sysfs.trim()) {
      toast(bad || 'Enter a sysfs LED identifier (e.g. blue:status).', 'error');
      return;
    }
    busy = true;
    try {
      await addLed({
        name: d.name.trim() || d.sysfs.trim(),
        sysfs: d.sysfs.trim(),
        trigger: d.trigger,
        defaultOn: d.defaultOn,
        dev: d.dev,
        interval: d.interval,
        mode: [...d.mode],
        delayon: d.delayOn,
        delayoff: d.delayOff
      });
      toast(tr('leds.ledRuleAdded', 'LED rule "{v}" added', { v: d.name.trim() || d.sysfs.trim() }));
      draft = { ...draft, name: '', sysfs: '', interval: '', mode: [] };
      showAdd = false;
      await load();
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not add LED rule', 'error');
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
      toast(tr('leds.removedLedRule', 'Removed LED rule "{name}"', { name: target.name }), 'info');
      await load();
    } catch {
      toast(tr('leds.couldNotRemoveLedRule', 'Could not remove LED rule "{name}"', { name: target.name }), 'error');
    } finally {
      busy = false;
    }
  }

  function syncNewTrigger() {
    draft.trigger = triggerForNew(hwMap.get(draft.sysfs), draft.trigger);
  }

  function applyBoardHint(h: { name: string; sysfs: string }) {
    draft.name = h.name;
    draft.sysfs = h.sysfs;
    syncNewTrigger();
    showAdd = true;
  }

  onDestroy(
    registerUnsavedGuard({
      label: 'LED configuration',
      isDirty: () => !$session.readOnly && dirtyLeds.length > 0,
      save: async () => {
        for (const l of dirtyLeds) {
          if (!(await saveSingle(l))) return false;
        }
        return true;
      },
      discard: () => {
        void load();
      }
    })
  );
</script>

<svelte:window
  onclick={onDocClick}
  onkeydown={(e) => {
    if (e.key === 'Escape') openModeMenu = null;
  }}
/>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('leds.controlRouterIndicatorLedsNight', 'Control router indicator LEDs, Night Mode, network activity triggers, and blink timers.')}</p>
  </div>
  {#if !$session.readOnly}
    <div class="u-flex u-gap-8 u-flex-wrap">
      {#if leds.length || lightLeds}
        <button class="btn" type="button" onclick={() => toggleAll(false)} disabled={busy}>{tr('leds.turnAllLedsOff', 'Turn all LEDs off')}</button>
        <button class="btn" type="button" onclick={() => toggleAll(true)} disabled={busy}>{tr('leds.turnLedsOn', 'Turn LEDs on')}</button>
      {/if}
      {#if !noLeds}
        <button class="btn primary" type="button" onclick={() => (showAdd = !showAdd)} disabled={busy}>
          {showAdd ? tr('leds.closeForm', 'Close form') : tr('leds.addLedRule', '+ Add LED rule')}
        </button>
      {/if}
    </div>
  {/if}
</div>

{#if loading}
  <div class="panel led-col">
    <div class="panel-b led-skel">
      <div class="skel led-skel-sm"></div>
      <div class="skel led-skel-lg"></div>
    </div>
  </div>
{:else if error}
  <div class="panel led-col">
    <div class="panel-b led-err">
      <p class="led-err-msg" role="alert">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <InternetLight {hwLeds} rules={leds} rev={lightRev} bind:inUse={lightLeds} />

  {#if showAdd && !noLeds && !$session.readOnly}
    <LedAddForm
      bind:draft
      bind:openModeMenu
      {hwMap}
      {sysfsChoices}
      {availableHints}
      {netDevices}
      {busy}
      onSysfsChange={syncNewTrigger}
      onApplyHint={applyBoardHint}
      onCancel={() => (showAdd = false)}
      onCreate={createLed}
    />
  {/if}

  {#if noLeds && !leds.length}
    <div class="panel u-max-w-820">
      <div class="panel-b">
        <p class="u-m-0-0-8 u-fw-600">{tr('leds.noLeds', 'This router has no LED that OpenWrt can control.')}</p>
        <p class="hint u-m-0">{tr('leds.noLedsWhy', 'There is nothing to set on this page.')}</p>
      </div>
    </div>
  {:else if !leds.length}
    <div class="panel u-max-w-820">
      <div class="panel-b">
        <p class="u-m-0-0-8 u-fw-600">
          {tr('leds.noLedRulesYetThe', 'No LED rules yet: the router\'s lights follow their factory behaviour.')}
        </p>
        <p class="hint u-m-0">
          {#if $session.readOnly}
            {tr('leds.switchToAnAdministratorAccount', 'Switch to an administrator account to add or modify LED triggers.')}
          {:else}
            {tr('common.press', 'Press')} <b>{tr('leds.addLedRule', '+ Add LED rule')}</b> {tr('leds.toSetALightTo', 'to set a light to Always on, Off (Night Mode), Heartbeat, Blink, or Network activity.')}
          {/if}
        </p>
      </div>
    </div>
  {:else}
    <div class="led-grid">
      {#each leds as led, i (led.id)}
        <LedCard
          bind:led={leds[i]!}
          bind:openModeMenu
          rowDirty={isLedDirty(led, origMap)}
          taken={lightLeds?.includes(led.sysfs) ?? false}
          {sysfsChoices}
          {netDevices}
          {busy}
          onSysfsChange={() => onLedSysfsChange(led)}
          onDelete={() => (deleteTarget = led)}
          onSave={() => saveSingle(led)}
        />
      {/each}
    </div>
  {/if}

  <LuciMap
    maxWidth="820px"
    rows={[
      {
        what: 'Add, edit, or delete LED rules, triggers, netdev link/tx/rx modes & timer delays',
        luci: 'System → LED Configuration',
        config: '/etc/config/system'
      },
      { what: 'Internet status light (Flux only)', luci: '—', config: '/etc/config/flux' }
    ]}
  />
{/if}

<Modal
  open={!!deleteTarget}
  title={tr('leds.removeLedRule', 'Remove LED rule?')}
  message={deleteTarget
    ? `Remove "${deleteTarget.name}" (${deleteTarget.sysfs || deleteTarget.id}) from /etc/config/system?`
    : ''}
  confirmLabel={tr('common.remove', 'Remove')}
  danger={true}
  {busy}
  onCancel={() => (deleteTarget = null)}
  onConfirm={confirmDelete}
/>

<style>
  /* One centred column, the same width as the add form and the LuCI map (a lone card is not page-wide). */
  .led-col,
  .led-grid {
    max-width: 820px;
    width: 100%;
    margin-inline: auto;
  }
  .led-skel {
    display: grid;
    gap: 12px;
  }
  .led-skel-sm {
    height: 64px;
  }
  .led-skel-lg {
    height: 120px;
  }
  .led-err {
    text-align: center;
    padding: 40px;
  }
  .led-err-msg {
    color: var(--crit-text);
    margin: 0 0 14px;
  }
  .led-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
    gap: 16px;
  }
</style>
