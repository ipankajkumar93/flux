<script lang="ts">
  // U-TD13: Gateway-side "Ready to adopt". Lists standalone Flux routers on this LAN and adopts one
  // with that router's root password; join codes stay the fallback (BeaconsAddRouter above).
  import { onDestroy } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { POLL_MS } from '../../lib/defaults';
  import { adoptErrorText, adoptReadyNode, scanReadyNodes, type AdoptMode, type ReadyNode } from '../../lib/readyAdopt';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    onAdopted: () => Promise<void>;
  }
  let { onAdopted }: Props = $props();

  let nodes = $state<ReadyNode[]>([]);
  let scanning = $state(false);
  let loaded = $state(false);
  let scanError = $state('');
  let targetIp = $state('');
  let pw = $state('');
  let mode = $state<AdoptMode>('adopt');
  let adopting = $state(false);
  let httpAsk = $state(false);

  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      nodes = await scanReadyNodes();
      scanError = '';
    } catch (e) {
      scanError = errorText(e, tr('readyAdopt.scanFailed', 'Could not look for routers.'));
    } finally {
      loaded = true;
      scanning = false;
    }
  }

  void scan();
  const rescan = setInterval(() => {
    if (!adopting && !targetIp) void scan();
  }, POLL_MS.readyAdoptScan);
  onDestroy(() => {
    clearInterval(rescan);
    pw = '';
  });

  function openForm(ip: string) {
    targetIp = ip;
    pw = '';
    mode = 'adopt';
  }
  function closeForm() {
    targetIp = '';
    pw = '';
    httpAsk = false;
  }

  async function adopt(allowHttp: boolean) {
    const ip = targetIp;
    if (!ip || adopting) return;
    adopting = true;
    httpAsk = false;
    try {
      const res = await adoptReadyNode(ip, pw, mode, allowHttp);
      if (!res.ok && res.error === 'https_unavailable') {
        // Keep the password in the form until the user decides; nothing secret was sent yet.
        httpAsk = true;
        return;
      }
      pw = '';
      if (!res.ok) {
        toast(adoptErrorText(res.error, res.suggestedIp), 'error');
        return;
      }
      toast(
        res.mode === 'monitor'
          ? tr('readyAdopt.doneMonitor', '{ip} was added as a Monitored AP.', { ip })
          : tr('readyAdopt.doneAdopt', '{ip} was adopted into the mesh.', { ip }),
        'success'
      );
      closeForm();
      await Promise.all([scan(), onAdopted()]);
    } catch (e) {
      pw = '';
      toast(errorText(e, tr('readyAdopt.addFailed', 'Could not add this router.')), 'error');
      void scan();
    } finally {
      adopting = false;
    }
  }
</script>

{#if !$session.readOnly}
  <div class="panel ra-card">
    <div class="panel-h">
      <h2>{tr('readyAdopt.titleAdd', 'Ready to add')} <span class="cnt-pill">{nodes.length}</span></h2>
      <button class="btn sm ra-refresh" type="button" onclick={scan} disabled={scanning || adopting}>
        <span class="spin-ic" class:spinning={scanning}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
    </div>
    <div class="panel-b">
      <p class="hint ra-lead">
        {tr(
          'readyAdopt.leadAdd',
          'Flux routers on this network that are not in a mesh yet. Add one as an Adopted or Monitored AP. Only add a router you recognise: its root password is sent to it once and never stored.'
        )}
      </p>
      {#if !loaded}
        <Loading at="ready-to-adopt" inline />
      {:else if scanError}
        <p class="hint" role="alert">
          {scanError}
          <button class="link-btn" type="button" onclick={scan} disabled={scanning}>
            {tr('common.retry', 'Retry')}
          </button>
        </p>
      {:else if nodes.length === 0}
        <p class="hint ra-empty">
          {tr('readyAdopt.empty', 'No standalone Flux routers found on the LAN. You can still use Join codes above.')}
        </p>
      {:else}
        <ul class="ra-list">
          {#each nodes as n (n.ip)}
            {@const pwId = `ready-adopt-pw-${n.ip.replace(/\./g, '-')}`}
            {@const open = targetIp === n.ip}
            <li class="ra-item" class:open>
              <div class="ra-top">
                <span class="ra-ic" aria-hidden="true"><Icon name="d-router" size={22} /></span>
                <div class="ra-id">
                  <div class="ra-name">
                    <b>{n.name || n.ip}</b>
                    {#if n.version}
                      <span class="chip u-m-0">
                        {tr('readyAdopt.version', 'Flux {version}', { version: n.version })}
                      </span>
                    {/if}
                  </div>
                  <div class="ra-addr mono">
                    {#if n.name}<span>{n.ip}</span>{/if}
                    {#if n.mac}<span>{n.mac}</span>{/if}
                  </div>
                </div>
                {#if !open}
                  <button
                    class="btn sm primary ra-add"
                    type="button"
                    onclick={() => openForm(n.ip)}
                    disabled={adopting || !!targetIp}
                    aria-label={tr('readyAdopt.addNamed', 'Add {name}', { name: n.name || n.ip })}
                  >
                    {tr('readyAdopt.addBtn', 'Add…')}
                  </button>
                {/if}
              </div>
              {#if open}
                <form
                  class="ra-form"
                  onsubmit={(e) => {
                    e.preventDefault();
                    void adopt(false);
                  }}
                >
                  <div class="ra-field">
                    <span class="ra-lbl" id="{pwId}-mode">{tr('readyAdopt.modeLabel', 'Add as')}</span>
                    <div class="seg seg-inline" role="group" aria-labelledby="{pwId}-mode">
                      <button
                        type="button"
                        class:active={mode === 'adopt'}
                        aria-pressed={mode === 'adopt'}
                        disabled={adopting}
                        onclick={() => (mode = 'adopt')}
                      >
                        {tr('readyAdopt.modeAdopt', 'Adopted AP')}
                      </button>
                      <button
                        type="button"
                        class:active={mode === 'monitor'}
                        aria-pressed={mode === 'monitor'}
                        disabled={adopting}
                        onclick={() => (mode = 'monitor')}
                      >
                        {tr('readyAdopt.modeMonitor', 'Monitored AP')}
                      </button>
                    </div>
                    <p class="hint ra-note" aria-live="polite">
                      {mode === 'adopt'
                        ? tr('readyAdopt.adoptNote', 'Broadcasts your Wi-Fi and takes its settings from this Gateway.')
                        : tr(
                            'readyAdopt.monitorNote',
                            'Keeps its own Wi-Fi and settings; you only watch it from here.'
                          )}
                    </p>
                  </div>
                  <div class="ra-field">
                    <label class="ra-lbl" for={pwId}>
                      {tr('readyAdopt.pwLabel', 'Root password of {name}', { name: n.name || n.ip })}
                    </label>
                    <PasswordInput
                      id={pwId}
                      bind:value={pw}
                      placeholder={tr('readyAdopt.pwPlaceholder', 'Root password (blank if none)')}
                      autocomplete="new-password"
                    />
                  </div>
                  <div class="ra-actions">
                    <button class="btn sm" type="button" onclick={closeForm} disabled={adopting}>
                      {tr('common.cancel', 'Cancel')}
                    </button>
                    <button class="btn sm primary" type="submit" disabled={adopting}>
                      {adopting ? tr('readyAdopt.adding', 'Adding…') : tr('readyAdopt.confirmAdd', 'Add')}
                    </button>
                  </div>
                </form>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>

  <Modal
    open={httpAsk}
    title={tr('readyAdopt.httpTitle', 'Send the password without encryption?')}
    message={tr(
      'readyAdopt.httpBody',
      "{ip} doesn't offer HTTPS. Its root password and this mesh's join data (including Wi-Fi passwords) would cross your LAN unencrypted, readable by any device on it. Use a join code on that router instead if you are unsure.",
      { ip: targetIp }
    )}
    confirmLabel={tr('readyAdopt.httpConfirm', 'Send over HTTP')}
    danger
    busy={adopting}
    onConfirm={() => adopt(true)}
    onCancel={() => (httpAsk = false)}
  />
{/if}

<style>
  .ra-card {
    margin-bottom: 16px;
  }
  .ra-refresh {
    margin-left: auto;
  }
  .ra-lead {
    margin: 0 0 14px;
  }
  .ra-empty {
    margin: 0;
  }
  .ra-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .ra-item {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--panel);
    padding: 13px 15px;
    transition: border-color 0.12s;
  }
  .ra-item.open {
    border-color: var(--accent);
  }
  .ra-top {
    display: flex;
    align-items: center;
    gap: 13px;
  }
  .ra-ic {
    width: 40px;
    height: 40px;
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .ra-id {
    flex: 1;
    min-width: 0;
  }
  .ra-name {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 8px;
    font-size: 14.5px;
    overflow-wrap: anywhere;
  }
  .ra-name b {
    font-weight: 600;
  }
  .ra-addr {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 14px;
    margin-top: 3px;
    color: var(--muted);
    font-size: 12.5px;
  }
  .ra-addr span {
    white-space: nowrap;
  }
  .ra-add {
    flex: 0 0 auto;
  }
  .ra-form {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: 14px 24px;
    margin-top: 13px;
    padding-top: 13px;
    border-top: 1px solid var(--line);
  }
  .ra-lbl {
    display: block;
    margin-bottom: 6px;
    font-size: 13px;
    font-weight: 600;
  }
  .ra-note {
    margin: 6px 0 0;
  }
  .ra-actions {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .ra-field {
    min-width: 0;
  }
  .ra-field :global(.pw-wrap) {
    max-width: 100%;
  }
  @media (max-width: 480px) {
    .ra-top {
      flex-wrap: wrap;
    }
    .ra-add,
    .ra-actions .btn {
      flex: 1 1 100%;
    }
    .ra-actions {
      flex-wrap: wrap-reverse;
    }
  }
</style>
