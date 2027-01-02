<script lang="ts">
  // Packet steering: which CPU cores handle network traffic. Saves at once.
  import { onMount } from 'svelte';
  import { errorText } from '../../lib/errors';
  import { tr } from '../../lib/i18n';
  import { loadSteering, saveSteering, type SteeringMode, type SteeringState } from '../../lib/packetSteering';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import Help from '../Help.svelte';
  import Loading from '../Loading.svelte';

  let info = $state<SteeringState | null>(null);
  let mode = $state<SteeringMode>('auto');
  let failed = $state('');
  /** Until the first answer: the card may still come. */
  let reading = $state(true);
  let busy = $state(false);

  const single = $derived(info?.cores === 1);
  const LABEL: Record<SteeringMode, () => string> = {
    auto: () => tr('steering.auto', 'Automatic (recommended)'),
    all: () => tr('steering.all', 'All cores'),
    off: () => tr('common.off', 'Off')
  };
  const note = $derived.by(() => {
    if (single) {
      return tr(
        'steering.single',
        'This router has one CPU core, so there is nothing to share out. Packet steering stays off.'
      );
    }
    if (mode === 'all') {
      return tr(
        'steering.allNote',
        'Every core helps with every connection. Can be faster or slower: compare with a speed test.'
      );
    }
    return mode === 'off'
      ? tr('steering.offNote', 'Network work is not shared out, so one core can become the limit.')
      : tr('steering.autoNote', 'OpenWrt shares network work between the cores.');
  });

  async function load() {
    try {
      info = await loadSteering();
      if (info) mode = info.mode;
      failed = '';
    } catch (e) {
      failed = errorText(e, tr('steering.loadFailed', 'Could not read the packet steering setting.'));
    } finally {
      reading = false;
    }
  }
  onMount(load);

  async function save() {
    busy = true;
    try {
      await saveSteering(mode);
      toast(tr('steering.saved', 'Packet steering: {mode}', { mode: LABEL[mode]() }), 'success');
    } catch (e) {
      toast(errorText(e, tr('steering.saveFailed', 'Could not change packet steering')), 'error');
    } finally {
      await load(); // show what the router has, not what was asked
      busy = false;
    }
  }
</script>

{#if failed}
  <div class="panel steer">
    <div class="steer-row">
      <h2>{tr('steering.title', 'Packet Steering')}</h2>
      <button class="btn sm" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
    <p class="hint" role="alert">{failed}</p>
  </div>
{:else if info}
  <div class="panel steer">
    <div class="steer-main">
      <div class="steer-copy">
        <div class="steer-title">
          <h2>
            {tr('steering.title', 'Packet Steering')}<Help
              text={tr(
                'steering.help',
                'Decides which CPU cores handle network traffic. Automatic suits almost everyone. All cores can help when one core is the limit, for example with SQM or PPPoE on a fast line. Traffic that the hardware forwards by itself (hardware offloading) is not affected.'
              )}
            />
          </h2>
          <span class="statechip st-off">
            {single ? tr('steering.oneCore', '1 core') : tr('steering.cores', '{n} cores', { n: info.cores })}
          </span>
        </div>
        <p class="hint" id="steer-note" role="status">{busy ? tr('common.applying', 'Applying…') : note}</p>
      </div>
      <select
        aria-label={tr('steering.title', 'Packet Steering')}
        aria-describedby="steer-note"
        bind:value={mode}
        onchange={save}
        disabled={busy || single || $session.readOnly}
      >
        {#each single ? (['off'] as const) : info.choices as c (c)}<option value={c}>{LABEL[c]()}</option>{/each}
      </select>
    </div>
  </div>
{:else if reading}
  <Loading />
{/if}

<style>
  .steer {
    width: 100%;
    max-width: 720px;
    margin: 0 auto 18px;
    padding: 12px 20px;
  }
  .steer-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
  }
  .steer-main {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
  }
  .steer-copy {
    min-width: 0;
    flex: 1 1 220px;
  }
  .steer-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 14px;
  }
  h2 {
    margin: 0;
    font-size: 15.5px;
  }
  .steer-row h2 {
    margin-right: auto;
  }
  .steer-main select {
    min-width: 0;
    max-width: 100%;
  }
  .hint {
    margin: 6px 0 0;
  }
</style>
