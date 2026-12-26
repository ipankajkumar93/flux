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
  import { noteMeshStatus } from '../lib/meshMembership';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';

  interface Props {
    onLeft?: () => void;
  }

  let { onLeft = () => {} }: Props = $props();

  let notice = $state<'' | 'removed' | 'gateway_left'>('');
  let gatewayIp = $state('');
  /** The router went back from restored settings that did not work (mesh-guard). */
  let restoreFailed = $state(false);
  let confirmOpen = $state(false);
  let busy = $state(false);

  onMount(() => {
    void call<{ state?: string; gateway_ip?: string; restore_failed?: boolean }>('flux.mesh', 'check_gateway', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshCheckGateway })
      .then((r) => {
        gatewayIp = String(r?.gateway_ip || '');
        restoreFailed = r?.restore_failed === true;
        notice = r?.state === 'removed' || r?.state === 'gateway_left' ? r.state : '';
      })
      .catch(() => { /* older flux-mesh without check_gateway, or no permission: show nothing */ });
  });

  async function leave() {
    busy = true;
    try {
      const r = await call<{ ok?: boolean; role?: string; message?: string }>('flux.mesh', 'leave', { restore_snapshot: false }, { retries: 0, timeoutMs: TIMEOUT_MS.meshAction });
      if (r?.ok === false) throw new Error(r.message || tr('meshMembershipBanner.theRouterRefusedToLeave', 'The router refused to leave the mesh.'));
      const st = await call<{ role?: string }>('flux.mesh', 'status', {}, { retries: 0 });
      if (st?.role !== 'standalone') throw new Error(tr('meshMembershipBanner.leaveDidNotCompleteThe', 'Leave did not complete; the router still reports it is in the mesh.'));
      noteMeshStatus(st);
      confirmOpen = false;
      notice = '';
      restoreFailed = false;
      toast(tr('meshMembershipBanner.thisRouterLeftTheMesh', 'This router left the mesh and can be managed on its own again.'), 'success');
      onLeft();
    } catch (e) {
      toast(errorText(e, tr('meshMembershipBanner.couldNotLeaveTheMesh', 'Could not leave the mesh')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if restoreFailed}
  <div class="caution u-mb-14" role="alert">
    <Icon name="i-warn" size={18} />
    <span>
      <b>{tr('meshMembershipBanner.oldSettingsDidNotWork', 'Old settings did not work:')}</b>
      {tr('meshMembershipBanner.wentBackToMeshSettings', 'this router lost its local network after going back to its settings from before the mesh, so it returned to its mesh settings by itself. To leave the mesh, leave without restoring the old settings.')}
    </span>
  </div>
{/if}
{#if notice}
  <div class="caution u-mb-14 u-flex-wrap u-gap-10" role="alert">
    <Icon name="i-warn" size={18} />
    <span class="u-flex-1-1-260">
      {#if notice === 'removed'}
        <b>{tr('meshMembershipBanner.removedFromTheMesh', 'Removed from the mesh:')}</b> {tr('meshMembershipBanner.theGatewayNoLongerIncludes', 'the Gateway ({gatewayIp}) no longer includes this router, probably because it was removed while this router was offline. It keeps its Wi-Fi but will not receive any more updates.', { gatewayIp })}
      {:else}
        <b>{tr('meshMembershipBanner.gatewayLeftTheMesh', 'Gateway left the mesh:')}</b> {tr('meshMembershipBanner.isNoLongerAMesh', '{gatewayIp} is no longer a mesh Gateway, so this router will not receive any more Wi-Fi updates.', { gatewayIp })}
      {/if}
      {tr('meshMembershipBanner.leaveTheMeshToManage', 'Leave the mesh to manage this router on its own again.')}
    </span>
    {#if !$session.readOnly}
      <button class="btn sm danger" type="button" onclick={() => (confirmOpen = true)}>{tr('meshMembershipBanner.leaveMesh', 'Leave mesh')}</button>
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
