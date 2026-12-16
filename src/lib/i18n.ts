// Lightweight internationalization (i18n) layer for Flux (AGENTS.md §6).
// Keeps messages externalizable with zero external runtime dependencies.
import { writable, get } from 'svelte/store';

export type Dict = Record<string, string>;

const en: Dict = {
  'common.apply': 'Apply',
  'common.applying': 'Applying…',
  'common.cancel': 'Cancel',
  'common.save': 'Save',
  'common.discard': 'Discard',
  'common.retry': 'Retry',
  'confirm.title': 'Keep these changes?',
  'confirm.revertingIn': 'Reverting in {seconds}s',
  'confirm.probing': 'Verifying link…',
  'confirm.reachable': 'Router reachable',
  'confirm.waiting': 'Waiting for router…',
  'confirm.keep': 'Keep changes',
  'confirm.revertNow': 'Revert now',
  'uci.externalWarning': 'Uncommitted changes from LuCI or another session exist in: {configs}. Review or discard them before applying.',
  'mgmt.title': 'Management connection check',
  'confirm.httpHandoff': 'Flux continues at a plain http:// address, so your sign-in session travels unencrypted over your network to get there, as on every http:// page. Turn on HTTPS to protect it.',
  'beacon.confirmNeeded': 'Sign in needed: confirm this router before Flux uses your Gateway password on it.',
  'beacon.gatewayPasswordUnavailable': 'Your Gateway password is not available in this tab. Sign in to this router with its own password.',
  'beacon.useGatewayPassword': 'Use my Gateway password',
  'beacon.useGatewayPasswordHint': 'Only for a router you set up yourself: Flux sends your Gateway admin password to {ip}.',
  'iface.restartMgmtBlocked': 'You are connected through "{name}". Restarting it from here would cut you off before it comes back. Restart it from a different connection, or reboot the router.',
  'iface.stopMgmtNeedsConfirm': 'You may be connected through "{name}". Stopping it can disconnect you from this router until it is started again from another connection or the router is rebooted.',
  'uci.plainApplyRisky': 'Not saved: unapplied changes to {configs} are waiting. Apply or discard them first (they need the safe apply with automatic undo).',
  'pkg.essential': '"{name}" keeps this router reachable or working, so Flux will not remove it.',
  'mesh.syncProfileUnreadable': 'Could not read this router\'s Wi-Fi settings, so nothing was sent to the access point. Try again.',
  'mesh.syncProfileEmpty': 'This router has no main Wi-Fi networks turned on, so nothing was sent: syncing would remove the access point\'s Wi-Fi.',
  'mesh.syncNotConfirmed': 'The access point did not confirm the new Wi-Fi settings. It is marked out of sync; try Sync again.',
  'dualwan.replaceTitle': 'Replace the existing Dual WAN setup?',
  'dualwan.replaceMessage': 'This router already has load-balancing settings that Flux did not create ({sections}). Applying removes them and replaces them with Flux\'s setup. To keep them, cancel and manage Dual WAN in LuCI.',
  'dualwan.replaceConfirm': 'Replace and apply',
  'monitor.probeOptIn': 'Off by default. When on, the router pings {target} every {minutes} min to log internet outages.',
  'segments.loadFailed': 'Could not read the {config} configuration from the router. Try again.',
  'segments.stagedElsewhere': 'Other changes are waiting to be applied ({configs}). Apply or discard them in Review changes first, then try again.',
  'segments.gone': '{name} no longer exists on the router.',
  'devices.bw.needReservation': 'A download limit needs a static IP reservation for this device. Reserve its IP address first.',
  'ap.serviceFailed': 'Could not {action} {service}: {error}',
  'ap.dhcpBlocked': "An automatic address can't be confirmed from here, because the new address isn't known until the Gateway hands it out. Use a fixed IP address for this Access Point.",
  'lan.dnsServerInvalid': 'Upstream DNS entries must be an IP address, IP#port, or /domain/IP',
  'extend.notConnected': 'The router has not got an address from that network yet. The password may be wrong. Choose Revert to restore the previous settings.',
  'extend.keptNotConnected': 'Kept, but the router is not connected to that network. Check the password and try again.',
  'extend.hiddenNetwork': '(hidden network)',
  'extend.unsupported': 'not supported',
  'extend.hiddenName': 'Enter the name of this network.',
  'extend.hiddenNamePh': 'Network name (SSID)',
  'usb.smbWrite': 'Allow changes from the network',
  'usb.smbWriteHelp': 'The share has no password. When this is on, any device on your network (including guests) can add, change or delete files on the drive. Leave it off for read-only sharing.',
  'usb.smbWriteWarn': 'Anyone on your network can change or delete these files, with no password.'
};

const catalogs: Record<string, Dict> = { en };
export const locale = writable<string>('en');

export function registerMessages(lang: string, messages: Dict): void {
  catalogs[lang] = { ...(catalogs[lang] ?? {}), ...messages };
}

export function t(key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string): string {
  const lang = get(locale);
  let msg = catalogs[lang]?.[key] ?? catalogs.en?.[key] ?? fallback ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      // null/undefined render as nothing, the same as a Svelte {expression} would.
      msg = msg.split(`{${k}}`).join(v == null ? '' : String(v));
    }
  }
  return msg;
}

/**
 * Every user-facing string goes through this (Phase 5, U-X7): a stable key for translators plus the
 * English text, which is the default when no catalog for the current locale has the key. The
 * English catalog (src/locales/en.json) is generated from these calls: `npm run i18n:extract`.
 * `{name}` placeholders are filled from `vars`.
 */
export function tr(key: string, en: string, vars?: Record<string, string | number | null | undefined>): string {
  return t(key, vars as Record<string, string | number> | undefined, en);
}
