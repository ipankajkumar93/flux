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
        <div class="skel ra-skel"></div>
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
        {#each nodes as n (n.ip)}
          <div class="form-row">
            <div class="lbl">
              <span>{n.name || n.ip}</span>
              <span class="hint mono">{n.ip}{n.mac ? ` · ${n.mac}` : ''}{n.version ? ` · v${n.version}` : ''}</span>
            </div>
            <div class="ctl ra-ctl">
              {#if targetIp === n.ip}
                <form
                  class="ra-form"
                  onsubmit={(e) => {
                    e.preventDefault();
                    void adopt(false);
                  }}
                >
                  <div class="seg ra-seg" role="group" aria-label={tr('readyAdopt.modeLabel', 'Add as')}>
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
                  <label class="sr-only" for="ready-adopt-pw-{n.ip.replace(/\./g, '-')}">
                    {tr('readyAdopt.pwLabel', 'Root password of {name}', { name: n.name || n.ip })}
                  </label>
                  <PasswordInput
                    id="ready-adopt-pw-{n.ip.replace(/\./g, '-')}"
                    bind:value={pw}
                    placeholder={tr('readyAdopt.pwPlaceholder', 'Root password (blank if none)')}
                    autocomplete="new-password"
                  />
                  <button class="btn sm primary" type="submit" disabled={adopting}>
                    {adopting ? tr('readyAdopt.adding', 'Adding…') : tr('readyAdopt.confirmAdd', 'Add')}
                  </button>
                  <button class="btn sm" type="button" onclick={closeForm} disabled={adopting}>
                    {tr('common.cancel', 'Cancel')}
                  </button>
                </form>
              {:else}
                <button
                  class="btn sm primary"
                  type="button"
                  onclick={() => openForm(n.ip)}
                  disabled={adopting || !!targetIp}
                >
                  {tr('readyAdopt.addBtn', 'Add…')}
                </button>
              {/if}
            </div>
          </div>
        {/each}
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
  .ra-seg {
    margin: 0;
  }
  .ra-lead {
    margin: 0 0 10px;
  }
  .ra-empty {
    margin: 0;
  }
  .ra-skel {
    height: 44px;
  }
  .ra-ctl {
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ra-form {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
  }
</style>
