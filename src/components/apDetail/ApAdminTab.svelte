<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Admin tab: the beacon's hostname and root password.
  import { untrack } from 'svelte';
  import { noteNodeName } from '../../lib/nodeNames';
  import PasswordInput from '../PasswordInput.svelte';
  import { loadSystem, saveSystem, setPassword, type SysCfg } from '../../lib/system';
  import { type ManagedBeacon } from '../../lib/meshSync';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { getVolatileAuthCreds } from '../../lib/ubus';
  import { hostnameProblem, passwordProblem } from '../../lib/validate';
  import LoadFailed from '../LoadFailed.svelte';
  import Loading from '../Loading.svelte';
  import { signInBeacon } from '../../lib/beaconSession';
  import { bumpDeviceConfig, session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beacon: ManagedBeacon;
    beaconLabel: string;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    loginUser: string;
    reloadToken: number;
  }

  let { client, beacon, beaconLabel, syncBackAfterMutation, loginUser, reloadToken }: Props = $props();

  let adminSys = $state<SysCfg | null>(null);
  let adminHostname = $state('');
  let adminOrigHostname = $state('');
  let adminPw1 = $state('');
  let adminPw2 = $state('');
  let loadingAdmin = $state(true);
  let savingAdmin = $state(false);

  async function loadAdminTab() {
    loadingAdmin = true;
    try {
      adminSys = await loadSystem(client());
      adminHostname = adminSys.hostname || beaconLabel || 'OpenWrt';
      adminOrigHostname = adminHostname;
    } catch (e) {
      toast(errorText(e, tr('apAdminTab.couldNotLoadBeaconSystem', 'Could not load beacon system settings')), 'error');
    } finally {
      loadingAdmin = false;
    }
  }

  async function saveAdminHostname() {
    if (!adminSys || $session.readOnly || savingAdmin) return;
    const h = adminHostname.trim();
    const bad = hostnameProblem(h);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingAdmin = true;
    try {
      adminSys = await saveSystem({ ...adminSys, hostname: h }, adminSys, client());
      adminOrigHostname = h;
      noteNodeName(beacon.ip, h); // every screen shows the new name now
      // Trigger beacon's _ensure_umdns immediately so Gateway discovers the new hostname
      await client()
        .call('flux.mesh', 'status', {}, { retries: 0 })
        .catch(() => {});
      bumpDeviceConfig();
      toast(tr('apAdminTab.renamedBeaconTo', 'Renamed beacon to {h}', { h }), 'success');
      await syncBackAfterMutation(true);
    } catch (e) {
      toast(errorText(e, tr('apAdminTab.couldNotUpdateHostname', 'Could not update hostname')), 'error');
    } finally {
      savingAdmin = false;
    }
  }

  async function saveAdminPassword(syncWithGateway = false) {
    if ($session.readOnly || savingAdmin) return;
    const gwCreds = syncWithGateway ? getVolatileAuthCreds() : null;
    const targetPw = syncWithGateway ? gwCreds?.password || '' : adminPw1;
    if (syncWithGateway) {
      if (!targetPw) {
        toast(tr('apAdminTab.gatewayPasswordIsNoLonger', 'Gateway password is no longer in browser memory — enter a password manually.'), 'info');
        return;
      }
    } else {
      const bad = passwordProblem(targetPw, { maxLen: 128, label: 'Beacon password' });
      if (bad) {
        toast(bad, 'error');
        return;
      }
      if (adminPw1 !== adminPw2) {
        toast(tr('apAdminTab.passwordsDoNotMatch', 'Passwords do not match'), 'error');
        return;
      }
    }
    savingAdmin = true;
    try {
      await setPassword(targetPw, client());
      adminPw1 = '';
      adminPw2 = '';
      // Refresh in-memory session immediately with the new password
      try {
        await signInBeacon(beacon.ip, loginUser.trim() || 'root', targetPw);
      } catch {
        toast(tr('apAdminTab.passwordChangedSignInAgain', 'Password changed on {beacon}, but signing in again failed. Sign in with the new password.', { beacon: beaconLabel }), 'warning');
        return;
      }
      toast(
        syncWithGateway
          ? `Synced login password with Gateway on ${beaconLabel}`
          : `Login password updated on ${beaconLabel}`,
        'success'
      );
    } catch (e) {
      toast(errorText(e, tr('apAdminTab.couldNotChangeBeaconPassword', 'Could not change beacon password')), 'error');
    } finally {
      savingAdmin = false;
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadAdminTab());
  });
</script>

{#if loadingAdmin}
  <Loading at="ap-admin" />
{:else}
  {#if !adminSys}
    <div class="u-mb-16">
      <LoadFailed
        message={tr('apAdminTab.couldNotLoadBeaconSystem', 'Could not load beacon system settings')}
        busy={loadingAdmin}
        onRetry={() => void loadAdminTab()}
      />
    </div>
  {:else}
    <div class="panel u-shadow-none u-mb-16">
      <div class="panel-h"><h2>{tr('apAdminTab.identityHostname', 'Identity & Hostname')}</h2></div>
      <div class="panel-b">
        <div class="form-row u-border-0 u-pb-8">
          <label class="lbl" for="ap-admin-host">
            {tr('common.hostname', 'Hostname')}<small>{tr('apAdminTab.shownOnBeaconsListMdns', 'Shown on Beacons list, mDNS, and SSH prompt')}</small>
          </label>
          <div class="ctl u-flex u-gap-8 u-flex-wrap u-w-100p">
            <input
              id="ap-admin-host"
              type="text"
              bind:value={adminHostname}
              placeholder={tr('apAdminTab.eGOfficeBeacon', 'e.g. office-beacon')}
              class="u-flex-1-1-200 u-min-w-0"
              disabled={$session.readOnly || savingAdmin}
            />
            <button
              class="btn primary"
              type="button"
              disabled={$session.readOnly ||
                savingAdmin ||
                !adminHostname.trim() ||
                adminHostname.trim() === adminOrigHostname}
              onclick={saveAdminHostname}
            >
              {savingAdmin ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}
            </button>
          </div>
        </div>
      </div>
    </div>
  {/if}

  <div class="panel u-shadow-none">
    <div class="panel-h">
      <h2>{tr('apAdminTab.beaconLoginPassword', 'Beacon Login Password')}</h2>
      {#if getVolatileAuthCreds()?.password && !$session.readOnly}
        <button
          class="btn sm u-ml-auto"
          type="button"
          disabled={savingAdmin}
          onclick={() => void saveAdminPassword(true)}
        >
          {tr('apAdminTab.syncPasswordWithGateway', 'Sync password with Gateway')}
        </button>
      {/if}
    </div>
    <div class="panel-b">
      <p class="hint u-m-0-0-12">
        {tr('apAdminTab.changesThe', 'Changes the')} <span class="mono">{tr('apAdminTab.root', 'root')}</span> {tr('apAdminTab.webUiSshPasswordOn', 'Web UI & SSH password on {beaconLabel}. Keeping it identical to your Gateway password enables automatic seamless sign-in across your mesh.', { beaconLabel })}
      </p>
      <div class="form-row">
        <label class="lbl" for="ap-pw1">{tr('apAdminTab.newPassword', 'New password')}</label>
        <div class="ctl">
          <PasswordInput
            id="ap-pw1"
            bind:value={adminPw1}
            policy={true}
            placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
            style="width:min(320px,100%);min-width:0"
            disabled={$session.readOnly || savingAdmin}
            autocomplete="new-password"
          />
        </div>
      </div>
      <div class="form-row u-border-0">
        <label class="lbl" for="ap-pw2">{tr('apAdminTab.confirmPassword', 'Confirm password')}</label>
        <div class="ctl">
          <PasswordInput
            id="ap-pw2"
            bind:value={adminPw2}
            placeholder={tr('apAdminTab.repeatPassword', 'Repeat password')}
            style="width:min(320px,100%);min-width:0"
            disabled={$session.readOnly || savingAdmin}
            autocomplete="new-password"
          />
        </div>
      </div>
      {#if !$session.readOnly}
        <div class="form-actions">
          <button
            class="btn primary"
            type="button"
            disabled={savingAdmin || !adminPw1 || adminPw1 !== adminPw2}
            onclick={() => void saveAdminPassword(false)}
          >
            {savingAdmin ? tr('common.updating', 'Updating…') : tr('apAdminTab.changePassword', 'Change Password')}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}
