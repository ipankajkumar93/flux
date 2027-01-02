<script lang="ts">
  // Wireless Backhaul (Mesh Wi-Fi, on the Gateway): which access points can reach it without a cable, set up and
  // take away. Shown inside the mesh plugin's page (pluginApi mountBackhaul).
  import { onMount, tick } from 'svelte';
  import {
    canTurnOff,
    isWirelessOnly,
    linkFacts,
    linkLog,
    linkVerdict,
    loadBackhaul,
    removeLinks,
    setUpLink,
    type BackhaulRouter,
    type SetupStep
  } from '../../lib/backhaul';
  import { ask } from '../../lib/ask';
  import { errorText } from '../../lib/errors';
  import { tr } from '../../lib/i18n';
  import { fmtTs } from '../../lib/speedUptimeView';
  import { backhaulWanted, openManage, session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import ApSignInNote from '../ApSignInNote.svelte';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import Loading from '../Loading.svelte';

  const AUTO_MS = 30_000;
  const STEPS: Record<SetupStep, () => string> = {
    gateway: () => tr('backhaul.stepGateway', 'Preparing the Gateway'),
    saving: () => tr('backhaul.stepSaving', 'Saving on the access point'),
    connecting: () => tr('backhaul.stepConnecting', 'Connecting over Wi-Fi'),
    testing: () => tr('backhaul.stepTesting', 'Testing without the cable'),
    keeping: () => tr('backhaul.stepKeeping', 'It works. Keeping the settings')
  };

  let panel = $state<HTMLElement>();
  let routers = $state<BackhaulRouter[]>([]);
  let loading = $state(true);
  let error = $state('');
  /** The router that is being changed, and how far the setup is. */
  let working = $state<string | null>(null);
  let step = $state('');

  const readOnly = $derived(Boolean($session.readOnly));
  const gateway = $derived(routers[0]);
  const aps = $derived(routers.slice(1));
  const locked = $derived(aps.filter((r) => r.problem === 'signIn'));
  // The note names the locked ones; the list holds only the others.
  const listed = $derived(aps.filter((r) => r.problem !== 'signIn'));
  const linked = $derived(aps.filter((r) => r.ready).length);

  async function load(quiet = false) {
    if (working !== null) return;
    if (!quiet) loading = true;
    try {
      const fresh = await loadBackhaul(tr('common.gateway', 'Gateway'));
      if (working !== null) return;
      routers = fresh;
      error = '';
    } catch (e) {
      if (!quiet) error = errorText(e, tr('backhaul.loadFailed', 'Could not read the wireless links.'));
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load().then(async () => {
      if (!$backhaulWanted) return;
      backhaulWanted.set(false);
      await tick();
      panel?.scrollIntoView({ block: 'center' });
    });
    const timer = setInterval(() => {
      // Also without a link: "Turn off" appears only once the Gateway no longer counts an access point (HW-140).
      if (!document.hidden && (linked > 0 || gateway?.ready)) void load(true);
    }, AUTO_MS);
    return () => clearInterval(timer);
  });

  async function change(r: BackhaulRouter, run: () => Promise<void>, done: string, failed: string) {
    working = r.ip;
    try {
      await run();
      toast(done, 'success');
    } catch (e) {
      toast(errorText(e, failed), 'error', 10_000);
    } finally {
      working = null;
      step = '';
      await load(true);
    }
  }

  async function setUp(r: BackhaulRouter) {
    const answer = await ask({
      title: tr('backhaul.setUpTitle', 'Set up a wireless link for {name}?', { name: r.name }),
      paragraphs: [
        tr(
          'backhaul.setUpText',
          'Leave its network cable connected. Flux connects it over Wi-Fi, switches the cable off for a moment to test the link, and tells you when you can unplug it. This takes up to 4 minutes.'
        ),
        tr(
          'backhaul.setUpWarn',
          'Wi-Fi on this access point, and the first time also on the Gateway, restarts for a few seconds. If the test fails, the old settings come back.'
        )
      ],
      confirmLabel: tr('backhaul.setUp', 'Set up')
    });
    if (!answer.confirmed) return;
    await change(
      r,
      () => setUpLink(r.ip, (s) => (step = STEPS[s]())),
      tr('backhaul.setUpDone', '{name} works without its cable now. You can unplug it.', { name: r.name }),
      tr('backhaul.setUpFailed', 'The wireless link could not be set up.')
    );
  }

  async function remove(r: BackhaulRouter) {
    if (isWirelessOnly(r)) {
      toast(
        tr(
          'backhaul.connectCable',
          'This access point is connected over Wi-Fi only. Connect its network cable first and wait about 15 seconds.'
        ),
        'warning'
      );
      return;
    }
    const answer = await ask({
      title: r.ip
        ? tr('backhaul.removeTitle', 'Remove the wireless link of {name}?', { name: r.name })
        : tr('backhaul.offTitle', 'Turn off Wireless Backhaul?'),
      paragraphs: [
        r.ip
          ? tr(
              'backhaul.removeText',
              'It then works only with its network cable. Other access points can no longer connect through it.'
            )
          : tr('backhaul.offText', 'The hidden network for access points is removed from the Gateway.'),
        tr('backhaul.restartNote', 'Wi-Fi restarts for a few seconds.')
      ],
      confirmLabel: r.ip ? tr('common.remove', 'Remove') : tr('backhaul.turnOff', 'Turn off'),
      danger: true
    });
    if (!answer.confirmed) return;
    step = tr('backhaul.stepRemoving', 'Removing');
    await change(
      r,
      () => removeLinks(r.ip),
      tr('backhaul.removed', 'Wireless link removed.'),
      tr('backhaul.removeFailed', 'The wireless link could not be removed.')
    );
  }
</script>

<div bind:this={panel} class="panel bh-panel u-max-w-960" aria-busy={loading || working !== null}>
  <div class="panel-h">
    <h2>
      {tr('backhaul.title', 'Wireless Backhaul')}
      <Help
        text={tr(
          'backhaul.help',
          'Access points talk to each other over a hidden, encrypted Wi-Fi network. Each one picks its way to the Gateway by signal, noise, how busy the channel is, speed and number of hops. If a 5 GHz link gets unstable, it tries another 5 GHz router first and uses 2.4 GHz only when none is left. Only the main network travels over the link, not separate networks such as Guest or IoT.'
        )}
      />
    </h2>
    <div class="u-ml-auto u-flex u-gap-8 u-flex-wrap">
      <button class="btn sm" type="button" onclick={() => load()} disabled={loading || working !== null}>
        <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
    </div>
  </div>
  <div class="panel-b">
    {#if error}
      <p class="u-c-crit-text u-m-0">{error}</p>
    {:else}
      <p class="hint u-m-0">
        {tr(
          'backhaul.intro',
          'Run access points without a network cable. Set each one up while its cable is connected, then unplug it.'
        )}
      </p>
      {#if gateway?.problem === 'update'}
        <p class="hint bh-note">
          {tr('backhaul.gatewayUpdate', 'Update Flux on the Gateway to use this, including the flux-mesh package.')}
        </p>
      {:else if gateway && !aps.length}
        <p class="hint bh-note">
          {tr('backhaul.noAps', 'No access points yet. Add one in Beacons as an Adopted AP first.')}
        </p>
      {:else if !gateway && loading}
        <Loading at="backhaul" inline />
      {:else if gateway}
        {#if locked.length}
          <div class="u-mt-14">
            <ApSignInNote nodes={locked} disabled={working !== null} onSignedIn={() => load(true)}>
              {tr('backhaul.signInWhy', 'Wireless links there are not shown and cannot be set up until you sign in.')}
            </ApSignInNote>
          </div>
        {/if}
        {#if listed.length}
          <ul class="bh-list">
            {#each listed as r (r.ip)}
              {@const verdict = linkVerdict(r, routers)}
              {@const facts = linkFacts(r.status)}
              {@const log = linkLog(r.status)}
              <li class="bh-row">
                <b class="bh-name">{r.name}</b>
                <div class="bh-info">
                  {#if working === r.ip}
                    <span class="statechip st-sched" role="status">{step}…</span>
                  {:else if r.problem === 'monitored'}
                    <span class="hint">
                      {tr(
                        'backhaul.monitored',
                        'Monitored AP: it keeps its own settings. To use this, switch it to Adopted AP under Manage.'
                      )}
                    </span>
                  {:else if r.problem === 'update'}
                    <span class="hint">{tr('autoChannel.updateFirst', 'Update Flux on this router first.')}</span>
                  {:else if r.problem === 'failed'}
                    <span class="hint">{r.error}</span>
                  {:else}
                    <span
                      class="statechip bh-state {verdict.tone === 'ok'
                        ? 'st-ok'
                        : verdict.tone === 'warn'
                          ? 'st-sched'
                          : 'st-off'}"
                    >
                      {verdict.text}
                    </span>
                    {#each facts as f (f)}<span class="hint">{f}</span>{/each}
                  {/if}
                </div>
                {#if r.problem === 'monitored' && !readOnly}
                  <div class="bh-act">
                    <button
                      class="btn sm"
                      type="button"
                      disabled={working !== null}
                      onclick={() => openManage(r.ip)}
                      aria-label={tr('backhaul.manageName', 'Manage {name}', { name: r.name })}
                    >
                      {tr('search.manage', 'Manage')}
                    </button>
                  </div>
                {:else if !r.problem && !readOnly}
                  <div class="bh-act">
                    {#if r.ready}
                      <button class="btn sm danger" type="button" disabled={working !== null} onclick={() => remove(r)}>
                        <Icon name="i-trash" size={14} />
                        {tr('common.remove', 'Remove')}
                      </button>
                    {:else}
                      <button class="btn sm" type="button" disabled={working !== null} onclick={() => setUp(r)}>
                        {tr('backhaul.setUp', 'Set up')}
                      </button>
                    {/if}
                  </div>
                {/if}
                {#if log.length && working !== r.ip}
                  <details class="bh-log">
                    <summary>{tr('backhaul.history', 'What happened')}</summary>
                    <ul>
                      {#each log as e, i (i)}
                        <li><span class="hint">{fmtTs(e.at)}</span> {e.text}</li>
                      {/each}
                    </ul>
                  </details>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if canTurnOff(routers) && !readOnly}
          <div class="bh-off">
            <span class="hint">
              {working === ''
                ? `${step}…`
                : tr('backhaul.unused', 'The Gateway is ready for access points, but none uses it.')}
            </span>
            <button class="btn sm" type="button" disabled={working !== null} onclick={() => gateway && remove(gateway)}>
              {tr('backhaul.turnOff', 'Turn off')}
            </button>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
</div>

<style>
  .bh-panel {
    margin-bottom: 16px;
  }
  .bh-note {
    margin: 14px 0 0;
  }
  .bh-list {
    list-style: none;
    margin: 18px 0 0;
    padding: 18px 0 0;
    border-top: 1px solid var(--line-soft);
    display: grid;
    gap: 16px;
  }
  .bh-row {
    display: grid;
    grid-template-columns: minmax(110px, 160px) minmax(0, 1fr) auto;
    gap: 8px 16px;
    align-items: center;
  }
  .bh-name {
    overflow-wrap: anywhere;
  }
  .bh-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    min-width: 0;
  }
  .bh-state {
    white-space: normal;
  }
  .bh-log {
    grid-column: 2 / -1;
    font-size: 13px;
  }
  .bh-log summary {
    cursor: pointer;
    color: var(--ink-dim);
    width: fit-content;
    padding: 4px 0;
  }
  .bh-log ul {
    margin: 6px 0 0;
    padding-left: 18px;
    display: grid;
    gap: 4px;
  }
  .bh-off {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    margin-top: 18px;
    padding-top: 18px;
    border-top: 1px solid var(--line-soft);
  }
  @media (max-width: 640px) {
    .bh-row {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .bh-info {
      grid-column: 1 / -1;
      grid-row: 2;
    }
    .bh-log {
      grid-column: 1 / -1;
    }
  }
</style>
