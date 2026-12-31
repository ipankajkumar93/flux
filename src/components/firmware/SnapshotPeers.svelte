<script lang="ts">
  // Snapshot copies on other mesh routers (U-SNAP-MORE). The Gateway and its Adopted APs keep each
  // other's latest snapshot; a router that was reset (and so forgot its mesh) is restored by signing
  // in to any peer and picking its own copy there.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isIpv4 } from '../../lib/validate';
  import { getBeaconClient } from '../../lib/beaconSession';
  import { loadSystem } from '../../lib/system';
  import { meshTargets, type MeshTarget } from '../../lib/meshTargets';
  import {
    exchangeWithAdoptedAps,
    getPeerCopy,
    listPeerCopies,
    macFromTag,
    peerChoices,
    routerMacTag,
    type ImportedSnapshot,
    type PeerChoice,
    type PeerOutcome
  } from '../../lib/snapshotCopies';
  import { signInToAp } from '../../lib/apSignIn';
  import ApSignInNote from '../ApSignInNote.svelte';
  import SnapshotSource from './SnapshotSource.svelte';

  interface Props {
    readOnly: boolean;
    onRead: (s: ImportedSnapshot, origin: string) => void;
  }
  let { readOnly, onRead }: Props = $props();

  const uid = $props.id();
  let targets = $state<MeshTarget[]>([]);
  let rows = $state<PeerOutcome[]>([]);
  // The note names the ones that need a sign-in; the list holds only the others.
  const listed = $derived(rows.filter((r) => !r.signIn));
  let busy = $state(false);
  let peerIp = $state('');
  /** Copies on the peer, this router's own first (HW-52: matched by MAC, not by name). */
  let peerCopies = $state<PeerChoice[] | null>(null);
  let peerErr = $state('');

  const adopted = $derived(targets.filter((t) => t.kind === 'adopt'));
  const ipOk = $derived(isIpv4(peerIp.trim()));

  onMount(async () => {
    try {
      targets = await meshTargets();
    } catch {
      toast(tr('mesh.apListFailed', 'Could not read the list of access points. Reload the page.'), 'error');
    }
  });

  async function exchange() {
    busy = true;
    try {
      const self = await loadSystem();
      // Re-read the targets: an AP signed in on this page after it opened (Show copies) counts now (HIL FB2c).
      targets = await meshTargets().catch(() => targets);
      rows = await exchangeWithAdoptedAps(
        targets.filter((t) => t.kind === 'adopt'),
        self.hostname
      );
      toast(
        rows.every((r) => r.ok)
          ? tr('firmware.peerDone', 'Snapshots exchanged with every access point.')
          : tr('firmware.peerSome', 'Some access points could not exchange snapshots. See the list.'),
        rows.every((r) => r.ok) ? 'success' : 'warning'
      );
    } catch (e) {
      toast(errorText(e, tr('firmware.peerFailed', 'Could not exchange snapshots with this access point.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function lookUp() {
    const ip = peerIp.trim();
    if (!ipOk) return;
    peerErr = '';
    peerCopies = null;
    if (!(await signInToAp(ip))) return;
    busy = true;
    try {
      const [copies, ownTag] = await Promise.all([listPeerCopies(getBeaconClient(ip)), routerMacTag()]);
      peerCopies = peerChoices(copies, ownTag);
    } catch (e) {
      peerErr = errorText(e, tr('firmware.peerListFailed', 'Could not read the copies on that router.'));
    } finally {
      busy = false;
    }
  }

  async function restore(p: PeerChoice) {
    busy = true;
    try {
      onRead(
        await getPeerCopy(p.key, getBeaconClient(peerIp.trim())),
        tr('firmware.peerOrigin', 'router {ip}', { ip: peerIp.trim() })
      );
    } catch (e) {
      toast(errorText(e, tr('firmware.peerListFailed', 'Could not read the copies on that router.')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<SnapshotSource
  icon="i-beacon"
  title={tr('firmware.peerTitle', 'Copies on other routers')}
  status={adopted.length > 0
    ? tr('firmware.peerStatusMesh', 'Adopted access points keep the latest one')
    : tr('firmware.peerStatus', 'Kept by another Flux router in your mesh')}
>
  {#if adopted.length > 0 && !readOnly}
    <p class="hint">
      {tr(
        'firmware.peerExplain',
        'This router and its adopted access points keep a copy of each other’s latest snapshot, so a router that was reset can be restored from another one.'
      )}
    </p>
    <div class="sc-acts">
      <button class="btn sm" type="button" disabled={busy} onclick={exchange}>
        {tr('firmware.peerExchange', 'Exchange with access points now')}
      </button>
    </div>
    {#if rows.length > 0}
      <ApSignInNote nodes={rows.filter((r) => r.signIn)} disabled={busy} onSignedIn={exchange}>
        {tr('firmware.signInWhy', 'Snapshots are not exchanged there until you sign in.')}
      </ApSignInNote>
      {#if listed.length}
        <ul class="peer-rows">
          {#each listed as r (r.ip)}
            <li>
              <span class="node-badge node-adopt">{r.name}</span>
              <div class="peer-state">
                {#if r.ok}
                  <span class="statechip st-ok">{tr('firmware.peerOk', 'Exchanged')}</span>
                {:else}
                  <span class="statechip st-paused">{tr('wifisched.apsNotUpdated', 'Not updated')}</span>
                  <span class="hint">{r.error}</span>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/if}

  {#if !readOnly}
    <div class="sc-row">
      <label for="{uid}-ip">{tr('firmware.peerFrom', 'Restore this router from')}</label>
      <input
        id="{uid}-ip"
        type="text"
        inputmode="decimal"
        placeholder={tr('firmware.peerIpExample', 'e.g. 192.168.1.2')}
        bind:value={peerIp}
        aria-invalid={peerIp !== '' && !ipOk}
      />
      <button class="btn sm" type="button" disabled={busy || !ipOk} onclick={lookUp}>
        {tr('firmware.peerLookUp', 'Show copies')}
      </button>
    </div>
    <p class="hint">
      {tr(
        'firmware.peerFromHint',
        'Address of another Flux router in your mesh. You sign in to it with its own password.'
      )}
    </p>
    {#if peerErr}<p class="sc-err" role="alert">{peerErr}</p>{/if}
    {#if peerCopies}
      {#if peerCopies.length === 0}
        <p class="hint">{tr('firmware.peerNone', 'That router holds no copies yet.')}</p>
      {:else}
        <ul class="sc-list">
          {#each peerCopies as p (p.key)}
            <li>
              <span>
                <b>{p.from}</b>
                {#if p.mac}<span class="mono hint">{macFromTag(p.mac)}</span>{/if}
                · {p.model || '—'} · {new Date(p.ts * 1000).toLocaleString()}
                {#if p.match === 'own'}
                  <span class="statechip st-ok">{tr('firmware.peerOwn', 'This router')}</span>
                {:else if p.match === 'nameOnly'}
                  <span class="peer-caution">
                    {tr(
                      'firmware.peerNameOnly',
                      'Matched by name only. Check that this copy is from this router before restoring.'
                    )}
                  </span>
                {:else}
                  <span class="peer-caution">{tr('firmware.peerOther', 'From another router.')}</span>
                {/if}
              </span>
              <button class="btn sm" type="button" disabled={busy} onclick={() => restore(p)}>
                {tr('firmware.previewRestore', 'Restore…')}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/if}
</SnapshotSource>

<style>
  /* The longest name sets the first column, so every state starts at the same place. */
  .peer-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: fit-content(50%) minmax(0, 1fr);
    gap: 8px 10px;
  }
  .peer-rows li {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
  }
  .peer-state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* HW-52: a copy not proven to be this router's says so under its line. */
  .peer-caution {
    display: block;
    color: var(--warn-text);
    font-size: 12.5px;
  }
</style>
