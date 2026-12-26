<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Asks before Flux is updated on the chosen routers.
  import { roleLabel } from '../../lib/softwareView';
  import type { FleetRouterUpdateStatus } from '../../lib/update';
  import Modal from '../Modal.svelte';

  interface Props {
    /** Null: closed. */
    targets: FleetRouterUpdateStatus[] | null;
    onCancel: () => void;
    onConfirm: () => void;
  }
  let { targets, onCancel, onConfirm }: Props = $props();
</script>

<Modal
  open={targets !== null}
  title={targets && targets.length > 1
    ? `Update Flux on ${targets.length} routers?`
    : `Update Flux on ${targets?.[0]?.name || 'router'}?`}
  confirmLabel={tr('software.updateNow', 'Update Now')}
  {onCancel}
  {onConfirm}
>
  {#if targets}
    <p class="u-m-0-0-8">
      {tr(
        'software.selectedBeaconsAreUpdatedFirst',
        'Selected beacons are updated first, and the Gateway updates last before reloading this tab. All router'
      )} <span class="mono"> /etc/config/* </span>
      {tr('software.settingsWiFiStaticIps', 'settings (Wi-Fi, static IPs, firewall, and mesh rules) stay untouched.')}
    </p>
    <ul class="u-m-0 u-pl-18 u-fs-13">
      {#each targets as t (t.ip)}
        <li>
          <b>{t.name}</b> ({roleLabel(t.role)}) —
          <span class="mono">{t.installedVersion || tr('common.installed', 'installed')} → {t.availableVersion}</span>
        </li>
      {/each}
    </ul>
  {/if}
</Modal>
