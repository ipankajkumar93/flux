<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → "Sign in to all beacons": one set of router credentials for every beacon not signed in.
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { unlockAllBeacons } from '../../lib/fleet';
  import { toast } from '../../lib/toast';

  interface Props {
    open: boolean;
    ips: string[];
    /** Re-read the list after signing in. */
    onDone: () => Promise<void>;
  }

  let { open = $bindable(), ips, onDone }: Props = $props();

  let unlockUser = $state('root');
  let unlockPass = $state('');
  let unlockingBeacons = $state(false);
  const plural = $derived(ips.length === 1 ? '' : 's');

  async function doUnlockAll() {
    // HW-24: an empty password is valid (a router with no root password); the router itself refuses it otherwise.
    if (!unlockUser.trim() || unlockingBeacons) return;
    unlockingBeacons = true;
    try {
      const res = await unlockAllBeacons(ips, unlockUser.trim(), unlockPass);
      unlockPass = '';
      open = false;
      if (res.failed.length) {
        toast(
          tr('devicesUnlockModal.signedInToBeaconsFailed', 'Signed in to {count} beacons; {count2} failed (check password in Beacons).', { count: res.succeeded.length, count2: res.failed.length }),
          'info'
        );
      } else {
        toast(tr('devicesUnlockModal.connectedToAllBeacons', 'Connected to all {count} beacons.', { count: res.succeeded.length }), 'success');
      }
      await onDone();
    } finally {
      unlockingBeacons = false;
    }
  }
</script>

<Modal
  {open}
  title={tr('devicesUnlockModal.signInToAllBeacons', 'Sign in to all beacons')}
  confirmLabel={unlockingBeacons ? tr('common.connecting', 'Connecting…') : tr('common.connect', 'Connect')}
  busy={unlockingBeacons}
  onCancel={() => {
    if (!unlockingBeacons) open = false;
  }}
  onConfirm={doUnlockAll}
>
  <p class="hint" style="margin:0 0 12px">
    {tr('devicesUnlockModal.enterTheSharedRouterCredentials', 'Enter the shared router credentials used by your {count} beacon{plural} to unlock per-AP device counts, VLAN tags, and live throughput.', { count: ips.length, plural })}
  </p>
  <div style="display:grid;gap:10px">
    <div>
      <label class="hint" for="un-user" style="display:block;margin-bottom:4px">{tr('common.username', 'Username')}</label>
      <input id="un-user" type="text" bind:value={unlockUser} autocomplete="username" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="un-pass" style="display:block;margin-bottom:4px">{tr('common.password', 'Password')}</label>
      <PasswordInput
        id="un-pass"
        bind:value={unlockPass}
        placeholder={tr('common.routerPassword', 'Router password')}
        autocomplete="current-password"
      />
    </div>
  </div>
</Modal>
