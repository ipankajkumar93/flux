<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  // Shown on an Adopted/Monitored AP when its Gateway no longer counts it as a mesh member
  // (removed while this router was offline) or the Gateway itself left the mesh. Without this the
  // router stays "Managed by Gateway" forever and never receives another sync (seen on hardware).
  import { TIMEOUT_MS } from '../lib/defaults';
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import { call } from '../lib/ubus';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';

  export let onLeft: () => void = () => {};

  let state: '' | 'removed' | 'gateway_left' = '';
  let gatewayIp = '';
  let confirmOpen = false;
  let busy = false;

  onMount(() => {
    void call<{ state?: string; gateway_ip?: string }>('flux.mesh', 'check_gateway', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshCheckGateway })
      .then((r) => {
        gatewayIp = String(r?.gateway_ip || '');
        state = r?.state === 'removed' || r?.state === 'gateway_left' ? r.state : '';
      })
      .catch(() => { /* older flux-mesh without check_gateway, or no permission: show nothing */ });
  });

  async function leave() {
    busy = true;
    try {
      const r = await call<{ ok?: boolean; role?: string }>('flux.mesh', 'leave', { restore_snapshot: false }, { retries: 0, timeoutMs: TIMEOUT_MS.meshAction });
      if (r?.ok === false) throw new Error(tr('meshMembershipBanner.theRouterRefusedToLeave', 'The router refused to leave the mesh.'));
      const st = await call<{ role?: string }>('flux.mesh', 'status', {}, { retries: 0 });
      if (st?.role !== 'standalone') throw new Error(tr('meshMembershipBanner.leaveDidNotCompleteThe', 'Leave did not complete; the router still reports it is in the mesh.'));
      confirmOpen = false;
      state = '';
      toast(tr('meshMembershipBanner.thisRouterLeftTheMesh', 'This router left the mesh and can be managed on its own again.'), 'success');
      onLeft();
    } catch (e) {
      toast(errorText(e, tr('meshMembershipBanner.couldNotLeaveTheMesh', 'Could not leave the mesh')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if state}
  <div class="caution" role="alert" style="margin-bottom:14px;flex-wrap:wrap;gap:10px">
    <Icon name="i-warn" size={18} />
    <span style="flex:1 1 260px">
      {#if state === 'removed'}
        <b>{tr('meshMembershipBanner.removedFromTheMesh', 'Removed from the mesh:')}</b> {tr('meshMembershipBanner.theGatewayNoLongerIncludes', 'the Gateway ({gatewayIp}) no longer includes this router, probably because it was removed while this router was offline. It keeps its Wi-Fi but will not receive any more updates.', { gatewayIp })}
      {:else}
        <b>{tr('meshMembershipBanner.gatewayLeftTheMesh', 'Gateway left the mesh:')}</b> {tr('meshMembershipBanner.isNoLongerAMesh', '{gatewayIp} is no longer a mesh Gateway, so this router will not receive any more Wi-Fi updates.', { gatewayIp })}
      {/if}
      {tr('meshMembershipBanner.leaveTheMeshToManage', 'Leave the mesh to manage this router on its own again.')}
    </span>
    {#if !$session.readOnly}
      <button class="btn sm danger" type="button" on:click={() => (confirmOpen = true)}>{tr('meshMembershipBanner.leaveMesh', 'Leave mesh')}</button>
    {/if}
  </div>
{/if}

<Modal
  open={confirmOpen}
  title={tr('meshMembershipBanner.leaveTheMesh', 'Leave the mesh?')}
  message={tr('meshMembershipBanner.thisRouterKeepsItsCurrent', 'This router keeps its current Wi-Fi names, passwords and IP address. Fast roaming between routers is turned off and its Wi-Fi becomes editable here again.')}
  confirmLabel={tr('meshMembershipBanner.leaveMesh', 'Leave mesh')}
  danger={true}
  {busy}
  onConfirm={leave}
  onCancel={() => (confirmOpen = false)}
/>
