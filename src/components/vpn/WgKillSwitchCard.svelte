<script lang="ts">
  // WireGuard kill switch (U-TD12): settings + honest load/save states. Logic lives in lib/wgKillSwitch.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import Modal from '../Modal.svelte';
  import Help from '../Help.svelte';
  import Loading from '../Loading.svelte';
  import {
    killSwitchAffectsEveryone,
    killSwitchInputErrors,
    loadKillSwitch,
    saveKillSwitch,
    splitList,
    type WgKillSwitchConfig
  } from '../../lib/wgKillSwitch';

  let { clients }: { clients: { id: string; name: string }[] } = $props();

  let loading = $state(true);
  let loadError = $state('');
  let saved = $state('');
  let enabled = $state(false);
  let iface = $state('');
  let scope = $state<'all' | 'selected'>('all');
  let devicesText = $state('');
  let bypassText = $state('');
  let busy = $state(false);
  let warnOpen = $state(false);

  const readOnly = $derived(Boolean($session.readOnly));
  const cfg = $derived<WgKillSwitchConfig>({
    enabled,
    iface,
    scope,
    devices: splitList(devicesText),
    bypass: splitList(bypassText)
  });
  const errors = $derived(killSwitchInputErrors(cfg));
  const dirty = $derived(JSON.stringify(cfg) !== saved);

  async function load() {
    loading = true;
    loadError = '';
    try {
      const c = await loadKillSwitch();
      enabled = c.enabled;
      iface = clients.some((x) => x.id === c.iface) ? c.iface : (clients[0]?.id ?? '');
      scope = c.scope;
      devicesText = c.devices.join(', ');
      bypassText = c.bypass.join(', ');
      saved = JSON.stringify(cfg);
    } catch (e) {
      loadError = errorText(e, tr('vpn.ksLoadFailed', 'Could not read the kill switch settings.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function commit() {
    warnOpen = false;
    busy = true;
    try {
      await saveKillSwitch(cfg);
      toast(
        enabled ? tr('vpn.ksSaved', 'Kill switch applied') : tr('vpn.ksDisabled', 'Kill switch removed'),
        'success'
      );
      await load();
    } catch (e) {
      toast(errorText(e, tr('vpn.ksFailed', 'Could not update kill switch')), 'error');
    } finally {
      busy = false;
    }
  }

  function onSave() {
    if (errors.length || readOnly) return;
    if (killSwitchAffectsEveryone(cfg)) warnOpen = true;
    else void commit();
  }
</script>

{#if clients.length > 0}
  <div class="panel ks-panel">
    <div class="panel-h">
      <h2>{tr('vpn.wgKillSwitch', 'WireGuard kill switch')}</h2>
      <Help
        text={tr(
          'vpn.ksHelp',
          'Stops devices from reaching the internet directly through your ISP when the WireGuard tunnel is down, so their traffic never leaves unprotected. Access to this router is not affected.'
        )}
      />
    </div>
    <div class="panel-b">
      {#if loading}
        <Loading at="kill-switch" inline />
      {:else if loadError}
        <p class="hint" role="alert">
          {loadError} <button class="link-btn" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
        </p>
      {:else}
        <div class="form-row">
          <div class="lbl">{tr('vpn.enableKillSwitch', 'Block direct WAN leaks')}</div>
          <div class="ctl">
            <label class="toggle">
              <input
                type="checkbox"
                aria-label={tr('vpn.enableKillSwitch', 'Block direct WAN leaks')}
                bind:checked={enabled}
                disabled={readOnly || busy}
              /><span class="track"></span><span class="knob"></span>
            </label>
          </div>
        </div>
        {#if enabled}
          <div class="form-row">
            <label class="lbl" for="ks-iface">{tr('vpn.ksIface', 'Protected connection')}</label>
            <div class="ctl">
              <select id="ks-iface" bind:value={iface} disabled={readOnly || busy}>
                {#each clients as c (c.id)}
                  <option value={c.id}>{c.name}</option>
                {/each}
              </select>
            </div>
          </div>
          <div class="form-row">
            <label class="lbl" for="ks-scope">{tr('vpn.ksScope', 'Applies to')}</label>
            <div class="ctl">
              <select id="ks-scope" bind:value={scope} disabled={readOnly || busy}>
                <option value="all">{tr('vpn.ksAllDevices', 'All LAN devices')}</option>
                <option value="selected">{tr('vpn.ksSelectedDevicesMac', 'Selected devices (by MAC address)')}</option>
              </select>
            </div>
          </div>
          {#if scope === 'selected'}
            <div class="form-row">
              <label class="lbl" for="ks-devs">
                {tr('vpn.ksDevicesMac', 'Device MAC addresses')}
                <small>{tr('vpn.ksDevicesHint', 'Separate with commas or spaces')}</small>
              </label>
              <div class="ctl">
                <input
                  id="ks-devs"
                  type="text"
                  bind:value={devicesText}
                  placeholder={tr('vpn.ksMacExample', 'aa:bb:cc:dd:ee:01')}
                  disabled={readOnly || busy}
                />
              </div>
            </div>
          {/if}
          <div class="form-row">
            <label class="lbl" for="ks-bypass">
              {tr('vpn.ksBypassLbl', 'Reach directly (bypass the tunnel)')}
              <small>{tr('vpn.ksBypassHint', 'IPv4 addresses or networks. Needs VPN Policy Routing (pbr).')}</small>
            </label>
            <div class="ctl">
              <input
                id="ks-bypass"
                type="text"
                bind:value={bypassText}
                placeholder="203.0.113.10, 198.51.100.0/24"
                disabled={readOnly || busy}
              />
            </div>
          </div>
          <p class="hint ks-note">
            {tr(
              'vpn.ksIpv6Note',
              'IPv6 to your ISP is blocked for these devices too, so it cannot leak past the tunnel. If the tunnel only covers some addresses, everything else stops working for them.'
            )}
          </p>
        {/if}
        {#if errors.length}
          <ul class="ks-errs" role="alert">
            {#each errors as err, i (i)}<li>{err}</li>{/each}
          </ul>
        {/if}
        {#if !readOnly}
          <div class="form-actions">
            <button class="btn primary" type="button" onclick={onSave} disabled={busy || !dirty || errors.length > 0}>
              {busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}
            </button>
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<Modal
  open={warnOpen}
  title={tr('vpn.ksWarnTitleAll', 'Block direct internet for every LAN device?')}
  message={tr(
    'vpn.ksWarnMsgAll',
    'Your own device is included. Whenever the WireGuard tunnel is down, no LAN device reaches the internet until it is back. This router stays reachable, and the change rolls back in 90 seconds unless you confirm it.'
  )}
  confirmLabel={tr('common.apply', 'Apply')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onCancel={() => (warnOpen = false)}
  onConfirm={commit}
/>

<style>
  .ks-panel {
    max-width: 780px;
    margin-top: 16px;
    width: 100%;
    margin-inline: auto;
  }
  .ks-note {
    margin: 8px 0 0;
  }
  .ks-errs {
    margin: 8px 0 0;
    padding-left: 18px;
    color: var(--crit-text);
    font-size: 13px;
  }
</style>
