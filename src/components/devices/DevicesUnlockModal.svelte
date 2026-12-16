<script lang="ts">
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
    if (!unlockUser.trim() || !unlockPass || unlockingBeacons) return;
    unlockingBeacons = true;
    try {
      const res = await unlockAllBeacons(ips, unlockUser.trim(), unlockPass);
      unlockPass = '';
      open = false;
      if (res.failed.length) {
        toast(
          `Signed in to ${res.succeeded.length} beacons; ${res.failed.length} failed (check password in Beacons).`,
          'info'
        );
      } else {
        toast(`Connected to all ${res.succeeded.length} beacons.`, 'success');
      }
      await onDone();
    } finally {
      unlockingBeacons = false;
    }
  }
</script>

<Modal
  {open}
  title="Sign in to all beacons"
  confirmLabel={unlockingBeacons ? 'Connecting…' : 'Connect'}
  busy={unlockingBeacons}
  onCancel={() => {
    if (!unlockingBeacons) open = false;
  }}
  onConfirm={doUnlockAll}
>
  <p class="hint" style="margin:0 0 12px">
    Enter the shared router credentials used by your {ips.length} beacon{plural} to unlock per-AP device counts, VLAN tags,
    and live throughput.
  </p>
  <div style="display:grid;gap:10px">
    <div>
      <label class="hint" for="un-user" style="display:block;margin-bottom:4px">Username</label>
      <input id="un-user" type="text" bind:value={unlockUser} autocomplete="username" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="un-pass" style="display:block;margin-bottom:4px">Password</label>
      <PasswordInput
        id="un-pass"
        bind:value={unlockPass}
        placeholder="Router password"
        autocomplete="current-password"
      />
    </div>
  </div>
</Modal>
