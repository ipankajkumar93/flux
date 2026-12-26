<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Delete a Wi-Fi network: says who loses their connection before it is removed.
  import { toast } from '../../lib/toast';
  import { deleteSsid, type WifiRadio } from '../../lib/wireless';
  import { deleteSsidWarnings } from '../../lib/wirelessRun';
  import { deletesLastMainNetwork } from '../../lib/wirelessView';
  import Modal from '../Modal.svelte';

  interface Props {
    radios: WifiRadio[];
    /** This router is the mesh Gateway: deleting its last main network empties the Adopted APs too. */
    meshGateway: boolean;
    busy: boolean;
    onDeleted: () => Promise<void>;
  }
  let { radios, meshGateway, busy = $bindable(), onDeleted }: Props = $props();

  let deleteTarget = $state('');
  /** null while it is being checked. */
  let deleteWarnings = $state<string[] | null>([]);

  /** Opens the question for this network (its wifi-iface section). */
  export function ask(id: string) {
    deleteTarget = id;
    deleteWarnings = null;
    void deleteSsidWarnings(radios, (s) => s.ifaceId === id)
      .catch(() => [])
      .then((w) => {
        if (deleteTarget === id) deleteWarnings = w;
      });
  }

  async function confirmDeleteSsid() {
    if (!deleteTarget || busy) return;
    busy = true;
    try {
      await deleteSsid(deleteTarget);
      deleteTarget = '';
      await onDeleted();
    } catch {
      toast(tr('wireless.couldNotRemoveWiFi', 'Could not remove Wi-Fi network'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  open={!!deleteTarget}
  title={tr('wireless.deleteWiFiNetwork', 'Delete Wi-Fi network?')}
  message={tr('wireless.devicesCurrentlyUsingThisSsid', 'Devices currently using this SSID will disconnect.') +
    (meshGateway && deletesLastMainNetwork(radios, (x) => x.ifaceId === deleteTarget)
      ? ' ' +
        tr(
          'wireless.lastMainNetworkAdopted',
          'This is the last main Wi-Fi network, so Adopted APs stop broadcasting main Wi-Fi too.'
        )
      : '') +
    (deleteWarnings?.length ? ' ' + deleteWarnings.join(' ') : '')}
  confirmLabel={tr('common.deleteSsid', 'Delete SSID')}
  confirmDisabled={deleteWarnings === null}
  danger={true}
  {busy}
  onConfirm={confirmDeleteSsid}
  onCancel={() => (deleteTarget = '')}
/>
