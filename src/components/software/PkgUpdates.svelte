<script lang="ts">
  import { signInToAp } from '../../lib/apSignIn';
  // Package updates for the Gateway and each Adopted / Monitored AP (U-PKG-UPDATES).
  // Add-ons update one at a time after a dry run; firmware parts are only listed.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { defaultUbusClient, type UbusClient } from '../../lib/ubus';
  import { getBeaconClient } from '../../lib/beaconSession';
  import { meshTargets, type MeshTarget } from '../../lib/meshTargets';
  import { checkOpenWrtRelease } from '../../lib/firmware';
  import {
    listUpdates,
    releaseBehind,
    routerRelease,
    updatePackages,
    withoutUpdated,
    type PkgUpdate,
    type UpdateOutcome
  } from '../../lib/pkgUpdates';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PkgUpdateList from './PkgUpdateList.svelte';
  import Notice from '../Notice.svelte';

  interface Props {
    readOnly: boolean;
  }
  let { readOnly }: Props = $props();

  const uid = $props.id();
  let targets = $state<MeshTarget[]>([]);
  let target = $state(''); // '' = this router (the Gateway)
  let items = $state<PkgUpdate[] | null>(null);
  let problem = $state('');
  let loadErr = $state('');
  let checking = $state(false);
  let updating = $state(false);
  let step = $state('');
  let outcomes = $state<Record<string, UpdateOutcome>>({});
  let pending = $state<PkgUpdate[]>([]);
  let release = $state<{ running: string; latest: string } | null>(null);
  let releaseErr = $state('');

  const picked = $derived(targets.find((t) => t.ip === target));
  const addons = $derived((items ?? []).filter((p) => p.kind === 'addon'));
  const firmware = $derived((items ?? []).filter((p) => p.kind === 'firmware'));
  const confirmVars = $derived({
    list: pending.map((p) => p.name).join(', '),
    router: picked?.name ?? tr('pkgup.thisRouterLower', 'this router')
  });
  const kindLabel = (t: MeshTarget) =>
    t.kind === 'mon' ? tr('pkgup.monitoredAp', 'Monitored AP') : tr('pkgup.adoptedAp', 'Adopted AP');

  onMount(async () => {
    try {
      targets = await meshTargets();
    } catch {
      toast(tr('mesh.apListFailed', 'Could not read the list of access points. Reload the page.'), 'error');
    }
  });

  function clientFor(): UbusClient {
    return target ? getBeaconClient(target) : defaultUbusClient;
  }

  function pick(ip: string) {
    target = ip;
    items = null;
    outcomes = {};
    problem = loadErr = releaseErr = '';
    release = null;
  }

  async function check() {
    if (target && !(await signInToAp(target))) return;
    checking = true;
    loadErr = '';
    outcomes = {};
    try {
      const l = await listUpdates(clientFor());
      items = l.items;
      problem = l.problem;
    } catch (e) {
      loadErr = errorText(e, tr('pkgup.listFailedShort', 'Could not read the available updates.'));
    } finally {
      checking = false;
    }
  }

  async function runUpdates() {
    const list = pending;
    const known = items ?? [];
    pending = [];
    updating = true;
    let n = 0;
    try {
      const done = await updatePackages(list, known, clientFor(), (o) => {
        n += 1;
        outcomes = { ...outcomes, [o.name]: o };
        step = tr('pkgup.step', 'Updating {n} of {total}…', { n: Math.min(n + 1, list.length), total: list.length });
      });
      items = withoutUpdated(known, done);
      const ok = done.filter((o) => o.ok).length;
      toast(
        ok === done.length
          ? tr('pkgup.doneAll', '{n} package(s) updated.', { n: ok })
          : tr('pkgup.doneSome', '{ok} of {total} package(s) updated. See the list for the rest.', {
              ok,
              total: done.length
            }),
        ok === done.length ? 'success' : 'warning'
      );
    } finally {
      updating = false;
      step = '';
    }
  }

  async function checkRelease() {
    releaseErr = '';
    const [running, latest] = await Promise.all([routerRelease(clientFor()).catch(() => ''), checkOpenWrtRelease()]);
    if (!running || !latest) {
      releaseErr = tr(
        'pkgup.releaseUnknown',
        'Could not reach openwrt.org from this browser, or read the router’s release.'
      );
      return;
    }
    release = { running, latest: latest.latest };
  }
</script>

<div class="panel pu-panel">
  <div class="panel-h pu-head">
    <h2>
      {tr('pkgup.title', 'Package updates')}
      {#if items}<span class="cnt-pill">{addons.length}</span>{/if}
    </h2>
    <button class="btn sm" type="button" onclick={check} disabled={checking || updating}>
      <Icon name="i-refresh" size={14} />
      {checking ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
    </button>
  </div>
  <div class="panel-b">
    <div class="pu-target">
      {#if targets.length > 0}
        <label class="lbl" for="{uid}-router">{tr('wifisched.router', 'Router')}</label>
        <select
          id="{uid}-router"
          value={target}
          disabled={checking || updating}
          onchange={(e) => pick(e.currentTarget.value)}
        >
          <option value="">{tr('wifisched.thisRouter', 'This router')}</option>
          {#each targets as t (t.ip)}
            <option value={t.ip}>{t.name} ({kindLabel(t)})</option>
          {/each}
        </select>
      {/if}
      <button class="btn" type="button" onclick={checkRelease}>
        <Icon name="i-refresh" size={14} /> {tr('pkgup.checkRelease', 'Check OpenWrt releases')}
      </button>
    </div>

    {#if updating}
      <p class="pu-step" role="status">{step}</p>
    {/if}
    {#if loadErr}<p class="pu-err" role="alert">{loadErr}</p>{/if}
    {#if problem}<Notice>{problem}</Notice>{/if}

    {#if items === null && !checking && !loadErr}
      <p class="hint">
        {tr(
          'pkgup.intro',
          'See which installed packages have newer versions in the OpenWrt package feed. Add-ons such as ddns-scripts, pbr or usteer can be updated here; the router downloads them from the signed feed.'
        )}
      </p>
    {:else if items}
      <PkgUpdateList {addons} {firmware} {outcomes} busy={updating} {readOnly} onUpdate={(list) => (pending = list)} />
    {/if}

    {#if release || releaseErr}
    <div class="pu-rel">
      {#if release}
        {#if releaseBehind(release.running, release.latest)}
          <Notice>
            {tr(
              'pkgup.releaseBehind',
              'OpenWrt {latest} is out; this router runs {running}. Update the firmware on the Firmware & Backup page.',
              release
            )}
          </Notice>
        {:else}
          <p class="hint">
            {tr('pkgup.releaseLatest', 'This router runs OpenWrt {running}, the latest release.', release)}
          </p>
        {/if}
      {/if}
      {#if releaseErr}<p class="pu-err" role="alert">{releaseErr}</p>{/if}
    </div>
    {/if}
  </div>
</div>

<Modal
  open={pending.length > 0}
  title={tr('pkgup.confirmTitle', 'Update packages')}
  confirmLabel={tr('pkgup.update', 'Update')}
  busy={updating}
  onCancel={() => (pending = [])}
  onConfirm={runUpdates}
>
  <p class="hint pu-modal">
    {pending.length === 1
      ? tr(
          'pkgup.confirmOne',
          'Updates {list} on {router}. Its service restarts briefly. Settings in /etc/config are kept.',
          confirmVars
        )
      : tr(
          'pkgup.confirmBody',
          'Updates {list} on {router}, one at a time. Each package’s service restarts briefly. Settings in /etc/config are kept.',
          confirmVars
        )}
  </p>
</Modal>

<style>
  .pu-panel {
    margin-bottom: 18px;
  }
  .pu-head {
    flex-wrap: wrap;
    gap: 10px;
    justify-content: space-between;
  }
  .pu-target {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px 14px;
    margin-bottom: 12px;
  }
  .pu-target .lbl {
    font-weight: 600;
  }
  .pu-target select {
    flex: 0 1 420px;
    min-width: 0;
  }
  .pu-rel {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .pu-step {
    margin: 0 0 8px;
    font-weight: 600;
  }
  .pu-err {
    margin: 8px 0 0;
    font-size: 13px;
    overflow-wrap: anywhere;
    color: var(--crit-text);
  }
  .pu-modal {
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
