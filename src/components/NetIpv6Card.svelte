<script lang="ts">
  // Guest and IoT pages: IPv6 for the devices in this network, and why it is not there when it is not (TO_DO F-8).
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { startRollbackConfirm } from '../lib/confirm';
  import { POLL_MS } from '../lib/defaults';
  import { errorText } from '../lib/errors';
  import { loadV6, setV6, v6Text, type V6Mode, type V6Net, type V6State } from '../lib/netIpv6';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import Help from './Help.svelte';
  import Modal from './Modal.svelte';
  import Loading from './Loading.svelte';

  interface Props {
    id: V6Net;
    /** The network as the page calls it: "Guest Wi-Fi", "IoT Wi-Fi". */
    network: string;
    busy: boolean;
  }
  let { id, network, busy = $bindable() }: Props = $props();

  let now = $state<V6State | null>(null);
  let failed = $state(false);
  /** Until the first answer: the card may still come. */
  let reading = $state(true);
  let makeRoom = $state(false);

  const modes = $derived<{ mode: V6Mode; label: string }[]>([
    { mode: 'off', label: tr('common.off', 'Off') },
    { mode: 'local', label: tr('netIpv6.modeLocal', 'Private only') },
    { mode: 'full', label: tr('netIpv6.modeFull', 'With internet') }
  ]);
  const locked = $derived(busy || $session.readOnly);
  // Nothing to share out: turning it on would change nothing for the devices.
  const cannotFull = $derived(now?.room === 'single' && now.mode !== 'full');
  // Addresses arrive a few seconds after the change.
  const waiting = $derived(
    now !== null &&
      ((now.mode === 'full' && !now.range && now.room !== 'single') || (now.mode === 'local' && !now.privateRange))
  );

  async function load() {
    try {
      now = await loadV6(id);
      failed = false;
    } catch {
      failed = now === null;
    } finally {
      reading = false;
    }
  }

  function choose(mode: V6Mode) {
    if (!now || locked || mode === now.mode) return;
    if (mode === 'full' && now.room === 'main') makeRoom = true;
    else void apply(mode);
  }

  async function apply(mode: V6Mode, room = false) {
    if (busy) return;
    busy = true;
    try {
      await setV6(id, mode, network, room);
      makeRoom = false;
      const label =
        mode === 'off'
          ? tr('netIpv6.turnOff', 'IPv6 off for {network}', { network })
          : tr('netIpv6.turnOn', 'IPv6 for {network}', { network });
      startRollbackConfirm(label, { onKeep: load, onRevert: load });
    } catch (e) {
      toast(errorText(e, tr('netIpv6.failed', 'Could not change IPv6.')), 'error');
    } finally {
      busy = false;
      await load();
    }
  }

  onMount(load);
  $effect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS.netIpv6);
    return () => clearInterval(timer);
  });
</script>

{#if reading}
  <Loading at="net-ipv6-{id}" />
{:else if now || failed}
  <section class="panel u-mb-18 u-max-w-720" aria-labelledby="v6-{id}">
    <div class="panel-b v6-head" class:v6-wrap={id !== 'guest'}>
      <div class="v6-text">
        <h2 id="v6-{id}" class="u-m-0 u-fs-15-5 u-fw-700">
          {tr('netIpv6.title', 'IPv6')}
          <Help
            text={id === 'guest'
              ? tr(
                  'netIpv6.helpGuest',
                  'Guests get IPv6 addresses of their own and stay as separate as with IPv4: they reach the internet, but neither your devices nor this router.'
                )
              : tr(
                  'netIpv6.helpIot',
                  'Private only: addresses for devices that talk to each other in this network, such as Matter. For that, turn off "Client isolation" too, and put the controller in this network. With internet: also a way to the internet over IPv6. Your own devices stay protected in both.'
                )}
          />
        </h2>
        <p class="hint u-m-0 u-mt-2" role="status">
          {now ? v6Text(id, now) : tr('netIpv6.notRead', 'Could not read the IPv6 settings.')}
        </p>
      </div>
      {#if !now}
        <button class="btn sm" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
      {:else if id === 'guest'}
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('netIpv6.title', 'IPv6')}
            checked={now.mode !== 'off'}
            disabled={locked || cannotFull}
            onchange={(e) => {
              const next = e.currentTarget.checked;
              e.currentTarget.checked = !next; // the router decides; load() shows it
              choose(next ? 'full' : 'off');
            }}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      {:else}
        <div class="seg v6-seg" role="group" aria-label={tr('netIpv6.title', 'IPv6')}>
          {#each modes as m (m.mode)}
            <button
              type="button"
              class:active={now.mode === m.mode}
              aria-pressed={now.mode === m.mode}
              disabled={locked || (m.mode === 'full' && cannotFull) || (m.mode === 'local' && !now.canPrivate)}
              onclick={() => choose(m.mode)}
            >
              {m.label}
            </button>
          {/each}
        </div>
      {/if}
    </div>
    {#if now && now.mode === 'full' && !now.range && now.room === 'main'}
      <div class="panel-b v6-room">
        <button class="btn sm" type="button" disabled={locked} onclick={() => (makeRoom = true)}>
          {tr('netIpv6.makeRoom', 'Make room')}
        </button>
      </div>
    {/if}
  </section>
{/if}

<Modal
  open={makeRoom}
  title={tr('netIpv6.makeRoomTitle', 'Make room for IPv6?')}
  confirmLabel={tr('netIpv6.makeRoom', 'Make room')}
  {busy}
  onConfirm={() => void apply('full', true)}
  onCancel={() => (makeRoom = false)}
>
  <p class="u-m-0-0-10">
    {tr(
      'netIpv6.makeRoomWhat',
      'The main network now takes the whole IPv6 range of your provider. It then takes only the part it needs, and {network} gets one too. Your own devices keep their IPv6 addresses.',
      { network }
    )}
  </p>
  <p class="u-m-0">
    {tr(
      'netIpv6.makeRoomBut',
      'Only if another router behind this one gets an IPv6 range from here: it no longer gets one.'
    )}
  </p>
</Modal>

<style>
  .v6-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px 16px;
  }
  .v6-room {
    padding-top: 0;
  }
  .v6-text {
    flex: 1 1 0;
    min-width: 0;
  }
  .v6-wrap {
    flex-wrap: wrap;
  }
  .v6-wrap .v6-text {
    flex-basis: 260px;
  }
  .v6-seg {
    margin: 0;
  }
  /* The three choices fit in one line on the smallest phones. */
  @media (max-width: 360px) {
    .v6-seg button {
      padding-inline: 5px;
      font-size: 13px;
    }
  }
</style>
