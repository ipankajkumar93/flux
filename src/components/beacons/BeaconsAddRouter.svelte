<script lang="ts">
  // Beacons (Gateway): "Add another router": pairing mode, Join code, Pairing PIN / sync key, NTP server.
  import { untrack } from 'svelte';
  import AutoRefreshBadge from '../AutoRefreshBadge.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { wrapJoinCodeFm4 } from '../../lib/meshCrypto';
  import { enableGatewayNtpServer } from '../../lib/timeSync';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { confirmAdminPassword, getVolatileAuthCreds } from '../../lib/ubus';
  import { newSyncKey, type MeshStatus } from '../../lib/beaconsView';
  import BeaconsPairingCodes from './BeaconsPairingCodes.svelte';

  interface Props {
    meshStatus: MeshStatus | null;
    /** Seconds until the page re-reads the Join code (the page runs the timer). */
    codeCountdown: number;
    showAddRouter: boolean;
    pairMode: '' | 'auto' | 'pin';
    /** One-time key that locks FM4P codes; kept by the page so it survives opening Manage. */
    syncKey: string;
  }

  let {
    meshStatus = $bindable(),
    codeCountdown = $bindable(),
    showAddRouter = $bindable(),
    pairMode = $bindable(),
    syncKey = $bindable()
  }: Props = $props();

  let enablingNtp = $state(false);
  // Memory-only: after a page reload the session survives but the password does not.
  let credsTick = $state(0);
  let reauthPw = $state('');
  let reauthBusy = $state(false);

  let gatewayAuthPw = $derived($session && credsTick >= 0 ? getVolatileAuthCreds()?.password || '' : '');
  // Password-sync join codes (FM4P) are locked with a random sync key held only in this tab's
  // memory; the 8-digit PIN travels inside the envelope. Without the password: plain FM3 + PIN.
  let includeAdminPw = $derived(pairMode === 'auto');
  /** The auto mode needs the admin password in memory; until then no code is shown for it. */
  let codesReady = $derived(pairMode === 'pin' || (pairMode === 'auto' && Boolean(gatewayAuthPw)));
  let useFm4 = $derived(
    includeAdminPw && Boolean(meshStatus?.join_code && meshStatus?.pin && gatewayAuthPw && syncKey)
  );
  let displayedJoinCode = $derived(
    useFm4
      ? safeWrapFm4(meshStatus?.join_code ?? '', meshStatus?.pin ?? '', gatewayAuthPw, syncKey)
      : meshStatus?.join_code || ''
  );

  $effect.pre(() => {
    if (meshStatus?.role === 'controller' && !syncKey) untrack(() => (syncKey = newSyncKey()));
  });

  async function useAdminPassword() {
    if (!reauthPw || reauthBusy) return;
    reauthBusy = true;
    try {
      if (await confirmAdminPassword(reauthPw)) {
        reauthPw = '';
        credsTick++;
      } else toast('That password is not correct for this router.', 'error');
    } finally {
      reauthBusy = false;
    }
  }
  function safeWrapFm4(code: string, pin: string, pw: string, key: string): string {
    try {
      return wrapJoinCodeFm4(code, pin, pw, key);
    } catch {
      return code;
    }
  }
  async function turnOnGatewayNtp() {
    if ($session.readOnly || enablingNtp) return;
    enablingNtp = true;
    try {
      await enableGatewayNtpServer(Boolean($session.readOnly));
      if (meshStatus) meshStatus = { ...meshStatus, ntp_server_ready: true };
      toast('Gateway NTP time server enabled for beacons', 'success');
    } catch (err) {
      toast(errorText(err, 'Could not enable Gateway NTP server'), 'error');
    } finally {
      enablingNtp = false;
    }
  }
</script>

<div class="panel" style="margin-bottom:16px">
  <div class="panel-h">
    <h2>Add another router</h2>
    <span class="sub">extend coverage</span>
    {#if showAddRouter && codesReady}
      <AutoRefreshBadge prefix="Code rotates" intervalLabel="{codeCountdown}s" active={true} />
    {/if}
    <button
      class="btn sm {showAddRouter ? '' : 'primary'}"
      type="button"
      aria-expanded={showAddRouter}
      onclick={() => (showAddRouter = !showAddRouter)}
    >
      {showAddRouter ? 'Hide' : 'Add'}
    </button>
  </div>
  {#if showAddRouter}
    <div class="panel-b">
      <ol style="margin:0 0 14px;padding-left:20px;line-height:1.9">
        <li>Install Flux + <span class="mono">flux-mesh</span> on the second router.</li>
        <li>
          Choose below how it should sign in, then open <b>Beacons → Join an existing mesh</b> on it and enter the
          <b>Join code</b>
          and the {pairMode === 'pin' ? '8-digit Pairing PIN' : pairMode === 'auto' ? 'Sync key' : 'Sync key or PIN'} (codes
          expire after 10 minutes).
        </li>
        <li>Connect an Ethernet cable from any LAN port on this Gateway to the second router.</li>
      </ol>

      <fieldset class="pair-modes">
        <legend class="lbl">How should the new router sign in?</legend>
        <label class="pair-mode" class:sel={pairMode === 'auto'}>
          <input type="radio" name="pair-mode" value="auto" bind:group={pairMode} />
          <span>
            <b>Automatically <span class="statechip st-ok">Recommended</span></b>
            <small>
              The join code carries this Gateway's admin password, locked with a one-time sync key, so the Gateway can
              manage the new router straight away.
            </small>
          </span>
        </label>
        <label class="pair-mode" class:sel={pairMode === 'pin'}>
          <input type="radio" name="pair-mode" value="pin" bind:group={pairMode} />
          <span>
            <b>With a Pairing PIN</b>
            <small>
              The code carries no password. Use this if the new router has a different password; sign in to it from
              Beacons afterwards.
            </small>
          </span>
        </label>
      </fieldset>

      {#if pairMode === 'auto' && !gatewayAuthPw}
        <div class="form-row">
          <span class="lbl">Admin password<small>kept in this tab's memory only</small></span>
          <div class="ctl" style="display:grid;gap:6px">
            <span class="hint">
              For safety the password is not stored and is gone after a page reload. Enter it to make the code.
            </span>
            <form
              class="reauth"
              onsubmit={(e) => {
                e.preventDefault();
                void useAdminPassword();
              }}
            >
              <PasswordInput
                id="beacon-reauth-pw"
                bind:value={reauthPw}
                placeholder="Gateway admin password"
                autocomplete="current-password"
              />
              <button class="btn primary" type="submit" disabled={!reauthPw || reauthBusy}>
                {reauthBusy ? 'Checking…' : 'Use password'}
              </button>
            </form>
          </div>
        </div>
      {/if}

      {#if codesReady}
        <BeaconsPairingCodes bind:meshStatus bind:codeCountdown bind:syncKey {pairMode} {useFm4} {displayedJoinCode} />
      {/if}

      {#if meshStatus?.ntp_server_ready === false && !$session.readOnly}
        <div class="caution" style="margin-top:12px;justify-content:space-between;flex-wrap:wrap;gap:10px">
          <span>
            <b>Clock server off:</b> Enable Gateway NTP server so beacons stay time-synced automatically without an open browser
            tab.
          </span>
          <button class="btn sm primary" type="button" disabled={enablingNtp} onclick={turnOnGatewayNtp}>
            {enablingNtp ? 'Enabling…' : 'Enable Gateway NTP'}
          </button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .pair-modes {
    border: 0;
    margin: 0 0 6px;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .pair-modes legend {
    margin-bottom: 8px;
    padding: 0;
  }
  .pair-mode {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: 12px;
    cursor: pointer;
    background: var(--panel);
  }
  .pair-mode.sel {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--accent-soft);
  }
  .pair-mode input {
    margin-top: 3px;
  }
  .pair-mode small {
    display: block;
    margin-top: 3px;
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.45;
  }
  .reauth {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .reauth :global(.pw-outer) {
    flex: 1 1 220px;
    min-width: 0;
  }
</style>
