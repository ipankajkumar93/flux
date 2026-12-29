<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  // Shown on an Adopted/Monitored AP when its Gateway no longer counts it as a mesh member
  // (removed while this router was offline) or the Gateway itself left the mesh. Without this the
  // router stays "Managed by Gateway" forever and never receives another sync (seen on hardware).
  import { TIMEOUT_MS } from '../lib/defaults';
  import { onMount } from 'svelte';
  import Modal from './Modal.svelte';
  import EraseSecrets from './beacons/EraseSecrets.svelte';
  import { leaveFromHere, newPasswordProblem } from '../lib/beaconErase';
  import { call } from '../lib/ubus';
  import { meshMembership, noteMeshStatus } from '../lib/meshMembership';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import Notice from './Notice.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    onLeft?: () => void;
  }

  let { onLeft = () => {} }: Props = $props();

  let notice = $state<'' | 'removed' | 'gateway_left' | 'unproven'>('');
  let gatewayIp = $state('');
  /** The router went back from restored settings that did not work (mesh-guard). */
  let restoreFailed = $state(false);
  let confirmOpen = $state(false);
  let busy = $state(false);
  let erase = $state(true);
  let newPassword = $state('');
  const monitored = $derived($meshMembership?.mode === 'monitor');

  onMount(() => {
    void call<{ state?: string; gateway_ip?: string; restore_failed?: boolean }>('flux.mesh', 'check_gateway', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshCheckGateway })
      .then((r) => {
        gatewayIp = String(r?.gateway_ip || '');
        restoreFailed = r?.restore_failed === true;
        notice = r?.state === 'removed' || r?.state === 'gateway_left' || r?.state === 'unproven' ? r.state : '';
      })
      .catch(() => { /* older flux-mesh without check_gateway, or no permission: show nothing */ });
  });

  async function leave() {
    busy = true;
    try {
      const r = await leaveFromHere({ restore: false, monitored, erase: erase ? { password: newPassword } : null });
      const st = await call<{ role?: string }>('flux.mesh', 'status', {}, { retries: 0 });
      if (st?.role !== 'standalone') throw new Error(tr('meshMembershipBanner.leaveDidNotCompleteThe', 'Leave did not complete; the router still reports it is in the mesh.'));
      noteMeshStatus(st);
      confirmOpen = false;
      notice = '';
      restoreFailed = false;
      toast([tr('meshMembershipBanner.thisRouterLeftTheMesh', 'This router left the mesh and can be managed on its own again.'), r.erased].filter(Boolean).join(' '), 'success', 8000);
      onLeft();
    } catch (e) {
      toast(errorText(e, tr('meshMembershipBanner.couldNotLeaveTheMesh', 'Could not leave the mesh')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if restoreFailed}
  <Notice role="alert">
    <b>{tr('meshMembershipBanner.oldSettingsDidNotWork', 'Old settings did not work:')}</b>
    {tr('meshMembershipBanner.wentBackToMeshSettings', 'this router lost its local network after going back to its settings from before the mesh, so it returned to its mesh settings by itself. To leave the mesh, leave without restoring the old settings.')}
  </Notice>
{/if}
{#if notice}
  <Notice role="alert">
    {#if notice === 'removed'}
      <b>{tr('meshMembershipBanner.removedFromTheMesh', 'Removed from the mesh:')}</b> {tr('meshMembershipBanner.theGatewayNoLongerIncludes', 'the Gateway ({gatewayIp}) no longer includes this router, probably because it was removed while this router was offline. It keeps its Wi-Fi but will not receive any more updates.', { gatewayIp })}
    {:else if notice === 'unproven'}
      <b>{tr('meshMembershipBanner.gatewayNotRecognised', 'Gateway not recognised:')}</b> {tr('meshMembershipBanner.couldNotProve', 'the router at {gatewayIp} could not prove that it is the Gateway this access point joined. If you reset or replaced the Gateway, sign in to this access point there (Beacons) to pair them again.', { gatewayIp })}
    {:else}
      <b>{tr('meshMembershipBanner.gatewayLeftTheMesh', 'Gateway left the mesh:')}</b> {tr('meshMembershipBanner.isNoLongerAMesh', '{gatewayIp} is no longer a mesh Gateway, so this router will not receive any more Wi-Fi updates.', { gatewayIp })}
    {/if}
    {notice === 'unproven' ? tr('meshMembershipBanner.orLeave', 'Or leave the mesh to manage this router on its own.') : tr('meshMembershipBanner.leaveTheMeshToManage', 'Leave the mesh to manage this router on its own again.')}
    {#snippet action()}
      {#if !$session.readOnly}
        <button class="btn sm danger" type="button" onclick={() => (confirmOpen = true)}><Icon name="i-logout" size={14} /> {tr('meshMembershipBanner.leaveMesh', 'Leave mesh')}</button>
      {/if}
    {/snippet}
  </Notice>
{/if}

<Modal
  open={confirmOpen}
  title={tr('meshMembershipBanner.leaveTheMesh', 'Leave the mesh?')}
  message={tr('meshMembershipBanner.thisRouterKeepsItsAddress', 'This router keeps its IP address. Fast roaming between routers is turned off and its Wi-Fi can be changed here again.')}
  confirmLabel={tr('meshMembershipBanner.leaveMesh', 'Leave mesh')}
  danger={true}
  {busy}
  onConfirm={leave}
  confirmDisabled={erase && Boolean(newPasswordProblem('unknown', newPassword))}
  onCancel={() => (confirmOpen = false)}
>
  <EraseSecrets bind:erase bind:password={newPassword} shared="unknown" {monitored} restore={false} disabled={busy} />
</Modal>
