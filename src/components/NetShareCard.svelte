<script lang="ts">
  // Guest and IoT pages: does the network reach the access points, and what does each of them say (TO_DO F-1).
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { getBeaconClient } from '../lib/beaconSession';
  import { startRollbackConfirm } from '../lib/confirm';
  import { POLL_MS, TIMEOUT_MS } from '../lib/defaults';
  import { errorText } from '../lib/errors';
  import { meshTargets, type MeshTarget } from '../lib/meshTargets';
  import {
    apNetState,
    apNetText,
    isMeshGateway,
    isShared,
    setShare,
    type ApNetState,
    type ShareId
  } from '../lib/netShare';
  import { nodeBadge } from '../lib/fleet';
  import { nodeNameOf } from '../lib/nodeNames';
  import { MeshStatus, callChecked, getUciConfig } from '../lib/schemas';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { syncSharedNets } from '../lib/wirelessRun';
  import ApNodeIdentity from './ApNodeIdentity.svelte';
  import ApSignInNote from './ApSignInNote.svelte';
  import Help from './Help.svelte';
  import Loading from './Loading.svelte';

  interface Props {
    id: ShareId;
    /** The network as the page calls it: "Guest Wi-Fi", "IoT Wi-Fi". */
    network: string;
    busy: boolean;
    /** Reads the page again after the switch was used. */
    onChanged: () => unknown;
  }
  let { id, network, busy = $bindable(), onChanged }: Props = $props();

  let aps = $state<MeshTarget[]>([]);
  let shared = $state(false);
  let gateway = $state(false);
  /** Until the first answer: the card may still come. */
  let reading = $state(true);
  let states = $state<Record<string, ApNetState>>({});

  const asked = $derived(aps.filter((a) => a.signedIn));
  const names = $derived(aps.map((a) => $nodeNameOf(a.ip, a.name)).join(', '));
  // "ok" changes seldom (an access point loses the way to the Gateway); everything else can get better any moment.
  const waiting = $derived(shared && asked.some((a) => states[a.ip] !== 'ok'));

  async function askAps() {
    if (!shared) return;
    await Promise.all(
      asked.map(async (a) => {
        const st = await callChecked(
          MeshStatus,
          'flux.mesh',
          'status',
          {},
          { retries: 0, timeoutMs: TIMEOUT_MS.meshStatusConfirm },
          getBeaconClient(a.ip)
        ).catch(() => null);
        states[a.ip] = st ? apNetState(st.nets, id) : 'unknown';
      })
    );
  }

  async function load() {
    try {
      const [net, list, isGateway] = await Promise.all([getUciConfig('network'), meshTargets(), isMeshGateway()]);
      shared = isShared(net, id);
      aps = list.filter((t) => t.kind === 'adopt');
      gateway = isGateway;
      await askAps();
    } catch {
      aps = []; // the page works without this card
    } finally {
      reading = false;
    }
  }

  async function kept() {
    await onChanged();
    await load();
    await syncSharedNets();
    await askAps();
  }

  async function toggle(next: boolean) {
    if (busy) return;
    busy = true;
    const label = next
      ? tr('netShare.turnOn', '{network} on access points', { network })
      : tr('netShare.turnOff', '{network} on this router only', { network });
    try {
      await setShare(id, next, network);
      startRollbackConfirm(label, { onKeep: () => void kept(), onRevert: () => void load() });
      shared = next;
      states = {};
    } catch (e) {
      toast(errorText(e, tr('netShare.failed', 'Could not change this.')), 'error');
      await load();
    } finally {
      busy = false;
    }
  }

  onMount(load);
  $effect(() => {
    if (!shared || !asked.length) return;
    const timer = setInterval(() => {
      if (!document.hidden) void askAps();
    }, waiting ? POLL_MS.apNets : POLL_MS.apNetsOk);
    return () => clearInterval(timer);
  });
</script>

{#if reading}
  <Loading at="net-share-{id}" />
{:else if gateway && aps.length}
  <section class="panel u-mb-18 u-max-w-720" aria-labelledby="share-{id}">
    <div class="panel-b">
      <div class="share-head">
        <div>
          <h2 id="share-{id}" class="u-m-0 u-fs-15-5 u-fw-700">
            {tr('netShare.title', 'Broadcast on access points')}
            <Help
              text={tr(
                'netShare.help',
                'Your access points then broadcast the same name and password, so a device can use this network in the whole house. Its traffic still goes through this router, and the devices stay separate from your own ones. Access points cannot have a network of their own here.'
              )}
            />
          </h2>
          <p class="hint u-m-0 u-mt-2">
            {shared
              ? id === 'guest'
                ? tr('netShare.onGuest', 'Guests keep their connection while they walk through the house.')
                : tr(
                    'netShare.onIot',
                    'IoT devices can be anywhere in the house, near this router or near an access point.'
                  )
              : tr('netShare.offNow', 'Now only this router broadcasts it, not {names}.', { names })}
          </p>
        </div>
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('netShare.title', 'Broadcast on access points')}
            checked={shared}
            disabled={busy || $session.readOnly}
            onchange={(e) => void toggle(e.currentTarget.checked)}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if shared && asked.length}
      <div class="ap-tbl-wrap">
        <table class="clients ap-tbl share-list">
          <thead>
            <tr>
              <th>{tr('common.router', 'Router')}</th>
              <th>{tr('common.mode', 'Mode')}</th>
              <th>{tr('common.status', 'Status')}</th>
            </tr>
          </thead>
          <tbody>
            {#each asked as a (a.ip)}
              {@const t = apNetText(states[a.ip] ?? 'checking')}
              <tr>
                <td><ApNodeIdentity name={$nodeNameOf(a.ip, a.name)} ip={a.ip} /></td>
                <td>
                  <span class={nodeBadge(a.kind)}>
                    {a.kind === 'mon'
                      ? tr('common.monitoredAp', 'Monitored AP')
                      : tr('common.adoptedAp', 'Adopted AP')}
                  </span>
                </td>
                <td>
                  <span class="share-state">
                    <span class="statechip {t.tone}">{t.chip}</span>{#if t.why}<span class="hint">{t.why}</span>{/if}
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
  {#if shared}
    <div class="share-note u-mb-18 u-max-w-720">
      <ApSignInNote nodes={aps.filter((a) => !a.signedIn)} onSignedIn={kept}>
        {tr('netShare.signInWhy', 'Sign in to bring {network} there too.', { network })}
      </ApSignInNote>
    </div>
  {/if}
{/if}

<style>
  /* Lines up with the cards above and below it. */
  .share-note {
    width: 100%;
    margin-inline: auto;
  }
  .share-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .share-state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
  }
  .share-state .hint {
    flex: 1 1 200px;
  }
</style>
