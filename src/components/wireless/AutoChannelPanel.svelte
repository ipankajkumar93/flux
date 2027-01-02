<script lang="ts">
  // Automatic channel (Channel Scanner): what each router measured, and whether it may move by itself.
  import { onMount } from 'svelte';
  import {
    bandName,
    loadAutoChannel,
    radioVerdict,
    setAutoChannelEverywhere,
    type AutoChannelMode,
    type AutoChannelRadio,
    type AutoChannelRouter
  } from '../../lib/autoChannel';
  import { getBeaconClient } from '../../lib/beaconSession';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { errorText } from '../../lib/errors';
  import { nodeBadge } from '../../lib/fleet';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { defaultUbusClient } from '../../lib/ubus';
  import { setRadioChannel, waitForRadiosHealthy } from '../../lib/wireless';
  import ApNodeIdentity from '../ApNodeIdentity.svelte';
  import ApSignInNote from '../ApSignInNote.svelte';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    /** The channel of this router changed: the page scans again. */
    onChanged: () => void;
    /** After the first load, also when it failed: a Wi-Fi scan before that would hold up the router's answers. */
    onReady?: () => void;
  }
  let { onChanged, onReady }: Props = $props();

  let routers = $state<AutoChannelRouter[]>([]);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');

  const readOnly = $derived(Boolean($session.readOnly));
  const mode = $derived<AutoChannelMode>(routers[0]?.mode ?? 'suggest');
  const MODES: { id: AutoChannelMode; label: () => string }[] = [
    { id: 'off', label: () => tr('autoChannel.off', 'Off') },
    { id: 'suggest', label: () => tr('autoChannel.suggest', 'Suggest only') },
    { id: 'auto', label: () => tr('autoChannel.auto', 'Switch automatically') }
  ];

  async function load() {
    loading = true;
    error = '';
    try {
      routers = await loadAutoChannel(tr('autoChannel.thisRouter', 'This router'));
    } catch (e) {
      error = errorText(e, tr('autoChannel.loadFailed', 'Could not load the automatic channel settings.'));
    } finally {
      loading = false;
    }
  }
  onMount(() => void load().then(() => onReady?.()));

  async function choose(next: AutoChannelMode) {
    if (busy || readOnly || (next === mode && routers.every((r) => r.problem || r.mode === next))) return;
    busy = true;
    try {
      const missed = await setAutoChannelEverywhere(next, routers);
      if (missed.length) {
        toast(
          tr(
            'autoChannel.someMissed',
            'Saved, but not on: {names}. Sign in to them or update Flux there, then choose it again.',
            {
              names: missed.join(', ')
            }
          ),
          'warning'
        );
      } else {
        toast(tr('autoChannel.saved', 'Automatic channel setting saved.'), 'success');
      }
      await load();
    } catch (e) {
      toast(errorText(e, tr('autoChannel.saveFailed', 'Could not save the automatic channel setting.')), 'error');
    } finally {
      busy = false;
    }
  }

  const locked = $derived(routers.filter((r) => r.problem === 'signIn'));
  // The note names the locked ones; the list holds only the others.
  const listed = $derived(routers.filter((r) => r.problem !== 'signIn'));
  const hasAps = $derived(routers.some((r) => Boolean(r.ip)));

  async function move(router: AutoChannelRouter, radio: AutoChannelRadio) {
    if (busy || !radio.better) return;
    busy = true;
    const client = router.ip ? getBeaconClient(router.ip) : defaultUbusClient;
    const done = () => {
      void load();
      if (!router.ip) onChanged();
    };
    try {
      await setRadioChannel(radio.id, String(radio.better), client);
      startRollbackConfirm(
        tr('autoChannel.moveLabel', '{band} on {router}: channel {ch}', {
          band: bandName(radio.band),
          router: router.name,
          ch: radio.better
        }),
        { client, onKeep: done, onRevert: done }
      );
      void waitForRadiosHealthy([radio.id], client).then((warns) => {
        for (const w of warns) toast(w, 'error');
      });
    } catch (e) {
      toast(errorText(e, tr('autoChannel.moveError', 'Could not switch the channel.')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="panel u-mb-18" aria-busy={loading || busy}>
  <div class="panel-h">
    <h2>
      {tr('autoChannel.title', 'Automatic channel')}
      <Help
        text={tr(
          'autoChannel.help',
          'Every 15 minutes each router reads how busy its own Wi-Fi channels are. This does not disturb anyone. When others use a channel more than half of the time for an hour, it looks for a clearly better one, at most once a day. With "Switch automatically" it moves there between 3 and 5 in the morning. Devices on that Wi-Fi band reconnect within seconds.'
        )}
      />
    </h2>
    <div class="u-ml-auto u-flex u-gap-8 u-flex-wrap">
      <button class="btn sm" type="button" onclick={load} disabled={loading || busy}>
        <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
    </div>
  </div>
  {#if loading && !routers.length}
    <Loading at="automatic-channel" inline />
  {:else}
  <div class="panel-b">
    {#if error}
      <p class="u-c-crit-text u-m-0">{error}</p>
    {:else}
      <div class="seg seg-inline ac-seg" role="group" aria-label={tr('autoChannel.title', 'Automatic channel')}>
        {#each MODES as m (m.id)}
          <button
            type="button"
            class:active={routers.length > 0 && mode === m.id}
            aria-pressed={routers.length > 0 && mode === m.id}
            disabled={readOnly || busy || routers.length === 0}
            onclick={() => choose(m.id)}
          >
            {m.label()}
          </button>
        {/each}
      </div>
      <p class="hint ac-note">
        {#if mode === 'off'}
          {tr('autoChannel.offNote', 'Channels are not watched. You can still scan and choose one yourself below.')}
        {:else if mode === 'auto'}
          {tr(
            'autoChannel.autoNote',
            'A radio moves only when its channel stayed busy and another is clearly better, at night, at most once a day.'
          )}
        {:else}
          {tr(
            'autoChannel.suggestNote',
            'Flux tells you here when a clearly better channel is available. Nothing changes on its own.'
          )}
        {/if}
      </p>

      {#if mode !== 'off' && locked.length}
        <div class="u-mt-18">
          <ApSignInNote nodes={locked} disabled={busy} onSignedIn={load}>
            {tr('autoChannel.signInWhy', 'Channels there are not shown or set until you sign in.')}
          </ApSignInNote>
        </div>
      {/if}
    {/if}
  </div>
  {#if !error && mode !== 'off' && listed.length}
    <div class="ap-tbl-wrap ac-list">
      <table class="clients ap-tbl">
        <thead>
          <tr>
            <th>{tr('common.router', 'Router')}</th>
            <th>{tr('common.mode', 'Mode')}</th>
            <th>{tr('common.status', 'Status')}</th>
          </tr>
        </thead>
        <tbody>
          {#each listed as r (r.ip)}
            <tr class="ac-router">
              <td><ApNodeIdentity name={r.name} ip={r.ip} /></td>
              <td>
                {#if r.ip}
                  <span class={nodeBadge('adopt')}>{tr('common.adoptedAp', 'Adopted AP')}</span>
                {:else if hasAps}
                  <span class={nodeBadge('gw')}>{tr('common.gateway', 'Gateway')}</span>
                {:else}
                  <span class="hint">—</span>
                {/if}
              </td>
              <td>
                {#if r.problem === 'update'}
                  <span class="hint">{tr('autoChannel.updateFirst', 'Update Flux on this router first.')}</span>
                {:else if r.problem === 'failed'}
                  <span class="hint">{r.error}</span>
                {:else}
                  {#if r.mode !== mode}
                    <div class="hint u-mb-4">
                      {tr('autoChannel.differs', 'Uses another setting. Choose one above to set it here too.')}
                    </div>
                  {/if}
                  {#if !r.radios.length}
                    <span class="hint">
                      {tr('autoChannel.noReading', 'No reading yet. The first one comes within 15 minutes.')}
                    </span>
                  {:else}
                    <ul class="ac-radios">
                      {#each r.radios as radio (radio.id)}
                        {@const v = radioVerdict(radio, r.mode)}
                        <li class="ac-radio">
                          <span class="ac-band">
                            {tr('autoChannel.bandChannel', '{band}, channel {ch}', {
                              band: bandName(radio.band),
                              ch: radio.channel
                            })}
                          </span>
                          <span class="hint ac-busy">
                            {#if radio.busy !== null}{tr('autoChannel.busyShare', '{pct}% busy', { pct: radio.busy })}{/if}
                          </span>
                          <span
                            class="statechip ac-verdict {v.tone === 'ok'
                              ? 'st-ok'
                              : v.tone === 'warn'
                                ? 'st-sched'
                                : 'st-off'}"
                          >
                            {v.text}
                          </span>
                          {#if radio.better && !radio.fixed && !readOnly}
                            <button class="btn sm ac-move" type="button" disabled={busy} onclick={() => move(r, radio)}>
                              {tr('autoChannel.moveNow', 'Switch to {ch}', { ch: radio.better })}
                            </button>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  {/if}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
  {/if}
</div>

<style>
  .ac-seg {
    margin-inline: auto;
    justify-content: center;
  }
  .ac-note {
    margin: 18px 0 0;
    text-align: center;
  }
  .ac-radios {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .ac-radio {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-height: 26px;
  }
  .ac-band {
    min-width: 136px;
  }
  .ac-busy {
    min-width: 62px;
  }
  .ac-verdict {
    white-space: normal;
  }
  .ac-move {
    flex: 0 0 auto;
  }
  @media (max-width: 760px) {
    .ac-band,
    .ac-busy {
      min-width: 0;
    }
  }
</style>
