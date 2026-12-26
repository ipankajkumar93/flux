// Wording for a joined router (Adopted or Monitored AP) leaving the Gateway's network. One source for
// the Beacons dialog and the Mesh Wi-Fi plugin (via the plugin API), so both popups always match.
import { tr } from './i18n';

export const LEAVE_NETWORK = {
  title: 'Leave the network?',
  confirmLabel: 'Leave network',
  busyLabel: 'Leaving…',
  adopted: (gatewayIp: string) =>
    `Removes this router from the Gateway's (${gatewayIp}) Beacons list and mesh Wi-Fi. It keeps its current Wi-Fi settings and operating mode.`,
  monitored: (gatewayIp: string) =>
    `Removes this router from the Gateway's (${gatewayIp}) Beacons list. It keeps its own Wi-Fi and settings and is no longer monitored.`,
  limitsNote: 'Internet limits set on this router (parental pause, schedules, blocks, bandwidth) stay active and can still be changed here.',
  restoreLabel: 'Also reset to pre-Adopt backup settings (overwrites current Wi-Fi, firewall & DHCP — keeps a non-conflicting LAN IP).',
  /** Shown with the reset option wherever it appears (Leave, switch to Monitored). */
  restoreHint: 'Left unticked, this router keeps working as an access point as it is now: a WAN port bridged into the LAN stays bridged.',
  left: (restored: boolean) => (restored ? 'Left the network and restored the previous router settings' : 'Left the network'),
  /** After a restore: the router checks itself (mesh-guard), no browser needed. */
  checking: () =>
    tr('leaveNetwork.checking', 'The router now checks its own network for 2 minutes and goes back to its current settings if the old ones do not work.'),
  /** `done` is the sentence for what did happen; `note` is the router's reason. */
  notRestored: (done: string, note: string) =>
    `${done} ${tr('leaveNetwork.notRestored', 'The settings from before the mesh were not restored.')}${note ? ` ${note}` : ''}`
} as const;
