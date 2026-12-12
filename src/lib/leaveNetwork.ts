// Wording for a joined router (Adopted or Monitored AP) leaving the Gateway's network. One source for
// the Beacons dialog and the Mesh Wi-Fi plugin (via the plugin API), so both popups always match.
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
  left: (restored: boolean) => (restored ? 'Left the network and restored the previous router settings' : 'Left the network')
} as const;
