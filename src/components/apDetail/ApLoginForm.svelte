<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail: sign in to the beacon (its own credentials, or the Gateway password with explicit consent).
  import Icon from '../Icon.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { type ManagedBeacon } from '../../lib/meshSync';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { t } from '../../lib/i18n';
  import {
    signInBeacon,
    signInBeaconWithGatewayPassword,
    isBeaconHttpAllowed,
    setBeaconHttpAllowed,
    type BeaconAuthState
  } from '../../lib/beaconSession';

  interface Props {
    beacon: ManagedBeacon;
    beaconLabel: string;
    auth: BeaconAuthState;
    loginUser: string;
    onClose: () => void;
    onSignedIn: () => Promise<void>;
  }

  let { beacon, beaconLabel, auth, loginUser = $bindable(), onClose, onSignedIn }: Props = $props();

  let loginPass = $state('');
  let signingIn = $state(false);
  let loginErr = $state('');

  // Explicit consent (S-10): the Gateway's own password is only sent to a router the admin picks here.
  async function doLoginWithGatewayPassword() {
    signingIn = true;
    loginErr = '';
    try {
      await signInBeaconWithGatewayPassword(beacon.ip);
      toast(tr('apLoginForm.connectedTo', 'Connected to {beaconLabel}', { beaconLabel }), 'success');
      await onSignedIn();
    } catch (e) {
      loginErr = (e instanceof Error && e.message) || 'Sign-in failed — check password or reachability.';
    } finally {
      signingIn = false;
    }
  }

  async function doLogin() {
    if (!loginUser.trim()) {
      loginErr = 'Enter the username for this beacon.';
      return;
    }
    signingIn = true;
    loginErr = '';
    try {
      await signInBeacon(beacon.ip, loginUser.trim(), loginPass);
      loginPass = '';
      toast(tr('apLoginForm.connectedTo', 'Connected to {beaconLabel}', { beaconLabel }), 'success');
      await onSignedIn();
    } catch (e) {
      loginErr = errorText(e, tr('apLoginForm.signInFailedCheckPassword', 'Sign-in failed — check password or reachability.'));
    } finally {
      signingIn = false;
    }
  }
</script>

<div class="panel-b u-max-w-480 u-m-8-auto">
  <div class="u-flex u-items-center u-gap-10 u-mb-8">
    <span class="hcard-ic u-w-32 u-h-32 u-radius-9" aria-hidden="true">
      <Icon name="i-lock" size={16} />
    </span>
    <h3 class="u-m-0 u-fs-15-5">{tr('apLoginForm.signInTo', 'Sign in to {beaconLabel}', { beaconLabel })}</h3>
  </div>
  <p class="hint u-m-0-0-18 u-lh-1-5">
    {tr('apLoginForm.enterThisRouterSOpenwrt', 'Enter this router\'s OpenWrt credentials to inspect live stats, manage packages, sync Wi-Fi, or reboot it through the Gateway. Credentials stay strictly in browser memory.')}
  </p>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      void doLogin();
    }}
    class="u-grid u-gap-14"
  >
    <div class="u-grid u-gap-6">
      <label for="ap-user" class="u-fs-13 u-fw-600 u-c-ink-dim">{tr('common.username', 'Username')}</label>
      <input id="ap-user" type="text" bind:value={loginUser} autocomplete="username" class="u-w-100p" />
    </div>
    <div class="u-grid u-gap-6">
      <label for="ap-pass" class="u-fs-13 u-fw-600 u-c-ink-dim">{tr('common.password', 'Password')}</label>
      <PasswordInput
        id="ap-pass"
        bind:value={loginPass}
        placeholder={tr('apLoginForm.enterRouterPassword', 'Enter router password')}
        style="width:100%"
        autocomplete="current-password"
      />
    </div>
    {#if loginErr}<p class="u-c-crit-text u-fs-13 u-m-0" role="alert">{loginErr}</p>{/if}
    {#if auth.httpsRequired && !isBeaconHttpAllowed(beacon.ip)}
      <div
        class="hint u-grid u-gap-8 u-m-0 u-p-10-12 u-border-1-solid-line u-radius-10"
      >
        <span>
          <b>{tr('apLoginForm.unencryptedSignIn', 'Unencrypted sign-in?')}</b> {tr('apLoginForm.thisRouterDoesNotAnswer', 'This router does not answer over HTTPS. Signing in over plain HTTP sends your password across the local network unencrypted. Install')} <span class="mono">{tr('apLoginForm.fluxFull', 'flux-full')}</span> {tr('apLoginForm.onItForHttpsOr', 'on it for HTTPS, or allow HTTP for this router only (until you close this tab).')}
        </span>
        <div>
          <button
            class="btn sm"
            type="button"
            disabled={signingIn}
            onclick={() => {
              setBeaconHttpAllowed(beacon.ip, true);
              void doLogin();
            }}
          >
            {tr('apLoginForm.allowHttpForAndConnect', 'Allow HTTP for {ip} and connect', { ip: beacon.ip })}
          </button>
        </div>
      </div>
    {/if}
    <div
      class="hint u-grid u-gap-8 u-m-0 u-p-10-12 u-border-1-solid-line u-radius-10"
    >
      <span>{t('beacon.useGatewayPasswordHint', { ip: beacon.ip })}</span>
      <div>
        <button class="btn sm" type="button" disabled={signingIn} onclick={() => void doLoginWithGatewayPassword()}>
          {t('beacon.useGatewayPassword')}
        </button>
      </div>
    </div>
    <div class="u-flex u-justify-flex-end u-gap-10 u-mt-4">
      <button class="btn" type="button" onclick={onClose}>{tr('common.cancel', 'Cancel')}</button>
      <button class="btn primary u-min-w-120 u-justify-center" type="submit" disabled={signingIn}>
        {signingIn ? tr('common.connecting', 'Connecting…') : tr('common.connect', 'Connect')}
      </button>
    </div>
  </form>
</div>
