<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (Gateway): "Add another router": pairing mode, Join code with its one-time key, NTP server.
  import { onMount, untrack } from 'svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { addPasswordToJoinCode } from '../../lib/meshCrypto';
  import { enableGatewayNtpServer } from '../../lib/timeSync';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { call, confirmAdminPassword, getVolatileAuthCreds } from '../../lib/ubus';
  import { clockText, type JoinCodePair, type MeshStatus, type NewJoinCode } from '../../lib/beaconsView';
  import BeaconsPairingCodes from './BeaconsPairingCodes.svelte';

  interface Props {
    meshStatus: MeshStatus | null;
    showAddRouter: boolean;
    pairMode: '' | 'auto' | 'plain';
    /** The code on screen; kept by the page so it survives opening Manage. */
    joinCode: JoinCodePair | null;
  }

  let {
    meshStatus = $bindable(),
    showAddRouter = $bindable(),
    pairMode = $bindable(),
    joinCode = $bindable()
  }: Props = $props();

  let enablingNtp = $state(false);
  // Memory-only: after a page reload the session survives but the password does not.
  let credsTick = $state(0);
  let reauthPw = $state('');
  let reauthBusy = $state(false);

  let gatewayAuthPw = $derived($session && credsTick >= 0 ? getVolatileAuthCreds()?.password || '' : '');
  /** The auto mode needs the admin password in memory; until then no code is shown for it. */
  let codesReady = $derived(pairMode === 'plain' || (pairMode === 'auto' && Boolean(gatewayAuthPw)));
  let displayedCode = $derived(
    !joinCode ? '' : pairMode === 'auto' ? addPasswordToJoinCode(joinCode.code, joinCode.key, gatewayAuthPw) : joinCode.code
  );

  let makingCode = $state(false);
  let codeError = $state('');
  let now = $state(Date.now());
  let msLeft = $derived(joinCode ? joinCode.expiresAt - now : 0);
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  // The first code appears by itself. An expired one is never swapped silently: its key may be half typed.
  $effect(() => {
    if (showAddRouter && codesReady && !$session.readOnly) untrack(() => !joinCode && !codeError && void makeCode());
  });

  async function makeCode() {
    if ($session.readOnly || makingCode) return;
    makingCode = true;
    codeError = '';
    try {
      const r = await call<NewJoinCode>('flux.mesh', 'new_join_code', {}, { retries: 0 });
      if (!r?.ok || !r.code || !r.key) throw new Error(r?.message || tr('beaconsAddRouter.noCode', 'The router did not make a join code.'));
      now = Date.now();
      joinCode = { code: r.code, key: r.key, expiresAt: now + 600_000 };
    } catch (err) {
      // A code that is still valid stays on screen.
      codeError = errorText(err, tr('beaconsAddRouter.couldNotMakeCode', 'Could not make a join code'));
    } finally {
      makingCode = false;
    }
  }

  async function useAdminPassword() {
    if (!reauthPw || reauthBusy) return;
    reauthBusy = true;
    try {
      if (await confirmAdminPassword(reauthPw)) {
        reauthPw = '';
        credsTick++;
      } else toast(tr('beaconsAddRouter.thatPasswordIsNotCorrect', 'That password is not correct for this router.'), 'error');
    } finally {
      reauthBusy = false;
    }
  }
  async function turnOnGatewayNtp() {
    if ($session.readOnly || enablingNtp) return;
    enablingNtp = true;
    try {
      await enableGatewayNtpServer(Boolean($session.readOnly));
      if (meshStatus) meshStatus = { ...meshStatus, ntp_server_ready: true };
      toast(tr('beaconsAddRouter.gatewayNtpTimeServerEnabled', 'Gateway NTP time server enabled for beacons'), 'success');
    } catch (err) {
      toast(errorText(err, tr('beaconsAddRouter.couldNotEnableGatewayNtp', 'Could not enable Gateway NTP server')), 'error');
    } finally {
      enablingNtp = false;
    }
  }
</script>

<div class="panel u-mb-16">
  <div class="panel-h">
    <h2>{tr('common.addAnotherRouter', 'Add another router')}</h2>
    <span class="sub">{tr('common.extendCoverage', 'extend coverage')}</span>
    {#if showAddRouter && codesReady && msLeft > 0}
      <span class="statechip st-off">{tr('beaconsAddRouter.validFor', 'Code valid for {time}', { time: clockText(msLeft) })}</span>
    {/if}
    <button
      class="btn sm {showAddRouter ? '' : 'primary'}"
      type="button"
      aria-expanded={showAddRouter}
      onclick={() => (showAddRouter = !showAddRouter)}
    >
      {showAddRouter ? tr('common.hide', 'Hide') : tr('common.add', 'Add')}
    </button>
  </div>
  {#if showAddRouter}
    <div class="panel-b">
      <ol class="u-m-0-0-14 u-pl-20 u-lh-1-9">
        <li>{tr('beaconsAddRouter.installFlux', 'Install Flux +')} <span class="mono">{tr('beaconsAddRouter.fluxMesh', 'flux-mesh')}</span> {tr('beaconsAddRouter.onTheSecondRouter', 'on the second router.')}</li>
        <li>
          {tr('beaconsAddRouter.chooseBelowHowItShould', 'Choose below how it should sign in, then open')} <b>{tr('beaconsAddRouter.beaconsJoinAnExistingMesh', 'Beacons → Join an existing mesh')}</b> {tr('beaconsAddRouter.onItAndEnterThe', 'on it and enter the')}
          <b>{tr('common.joinCode', 'Join code')}</b>
          {tr('beaconsAddRouter.andItsKey', 'and its one-time key (valid for 10 minutes).')}
        </li>
        <li>{tr('beaconsAddRouter.connectAnEthernetCableFrom', 'Connect an Ethernet cable from any LAN port on this Gateway to the second router.')}</li>
      </ol>

      <fieldset class="pair-modes">
        <legend class="lbl">{tr('beaconsAddRouter.howShouldTheNewRouter', 'How should the new router sign in?')}</legend>
        <label class="pair-mode" class:sel={pairMode === 'auto'}>
          <input type="radio" name="pair-mode" value="auto" bind:group={pairMode} />
          <span>
            <b>{tr('beaconsAddRouter.automatically', 'Automatically')} <span class="statechip st-ok">{tr('beaconsAddRouter.recommended', 'Recommended')}</span></b>
            <small>
              {tr('beaconsAddRouter.theJoinCodeCarriesThis', 'The join code carries this Gateway\'s admin password, locked with the one-time key. The new router takes that password, so you manage it with one click on "Use my Gateway password", nothing to type.')}
            </small>
          </span>
        </label>
        <label class="pair-mode" class:sel={pairMode === 'plain'}>
          <input type="radio" name="pair-mode" value="plain" bind:group={pairMode} />
          <span>
            <b>{tr('beaconsAddRouter.withoutThePassword', 'Without the password')}</b>
            <small>
              {tr('beaconsAddRouter.theCodeCarriesNoPassword', 'The code carries no password. Use this if the new router has a different password; sign in to it from Beacons afterwards.')}
            </small>
          </span>
        </label>
      </fieldset>

      {#if pairMode === 'auto' && !gatewayAuthPw}
        <div class="form-row">
          <span class="lbl">{tr('beaconsAddRouter.adminPassword', 'Admin password')}<small>{tr('beaconsAddRouter.keptInThisTabS', 'kept in this tab\'s memory only')}</small></span>
          <div class="ctl u-grid u-gap-6">
            <span class="hint">
              {tr('beaconsAddRouter.forSafetyThePasswordIs', 'For safety the password is not stored and is gone after a page reload. Enter it to make the code.')}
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
                placeholder={tr('beaconsAddRouter.gatewayAdminPassword', 'Gateway admin password')}
                autocomplete="current-password"
              />
              <button class="btn primary" type="submit" disabled={!reauthPw || reauthBusy}>
                {reauthBusy ? tr('common.checking', 'Checking…') : tr('beaconsAddRouter.usePassword', 'Use password')}
              </button>
            </form>
          </div>
        </div>
      {/if}

      {#if codesReady && $session.readOnly}
        <p class="hint u-m-10-0-0">
          {tr('beaconsAddRouter.readOnly', 'You are signed in read-only. Making a join code needs full access, because it carries the Wi-Fi passwords.')}
        </p>
      {:else if codesReady}
        <BeaconsPairingCodes code={displayedCode} key={joinCode?.key ?? ''} expired={Boolean(joinCode) && msLeft <= 0} busy={makingCode} error={codeError} onNew={makeCode} />
      {/if}

      {#if meshStatus?.ntp_server_ready === false && !$session.readOnly}
        <div class="caution u-mt-12 u-justify-space-between u-flex-wrap u-gap-10">
          <span>
            <b>{tr('beaconsAddRouter.clockServerOff', 'Clock server off:')}</b> {tr('beaconsAddRouter.enableGatewayNtpServerSo', 'Enable Gateway NTP server so beacons stay time-synced automatically without an open browser tab.')}
          </span>
          <button class="btn sm primary" type="button" disabled={enablingNtp} onclick={turnOnGatewayNtp}>
            {enablingNtp ? tr('beaconsAddRouter.enabling', 'Enabling…') : tr('beaconsAddRouter.enableGatewayNtp', 'Enable Gateway NTP')}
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
