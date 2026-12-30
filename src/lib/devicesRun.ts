// Devices screen actions with injectable deps (tested in tests/devices-view.test.ts): each picks the
// router that owns the setting (lib/controlPlacement.ts), refuses with a reason when that router
// cannot be changed now, runs the change and reports it. Each returns true when the router changed.
import { kickClient, removeReservation, renameDevice, reserveIp, wake, type DeviceRow } from './devices';
import type { FleetDeviceRow } from './fleet';
import {
  clientForAp,
  deviceGate,
  deviceRouter,
  type FleetControls
} from './fleetControls';
import { failText, toast } from './toast';
import { isIpv4 } from './validate';

export const deviceActionDeps = {
  reserveIp,
  removeReservation,
  renameDevice,
  wake,
  kickClient,
  toast
};
export type DeviceActionDeps = typeof deviceActionDeps;

/** Where the device's settings live and whether that router can be changed now. */
export interface DeviceCtx {
  controls: FleetControls;
  gatewayIp: string;
  gateCtx: Parameters<typeof deviceGate>[1];
}

/** Router holding this device's DHCP reservation; toasts the reason when it cannot be changed now. */
function writableRouter(r: DeviceRow, ctx: DeviceCtx, deps: Pick<DeviceActionDeps, 'toast'>) {
  const d = deviceRouter(r.mac, ctx.controls, r as FleetDeviceRow, ctx.gatewayIp, ctx.gateCtx);
  if (!d.gate.ok) {
    deps.toast(d.gate.reason, 'error');
    return null;
  }
  return d.client;
}

/** The address to reserve: the typed one for a reserved device, else its current one. '' when invalid. */
export function reserveAddress(r: Pick<DeviceRow, 'reservedIp' | 'draftIp' | 'ip'>): string {
  const ip = (r.reservedIp ? r.draftIp : r.ip).trim();
  return isIpv4(ip) ? ip : '';
}

/**
 * `start` runs once the request is about to go out (the page marks the row busy); it is not called
 * when the input or the owning router refuses the action.
 */
export async function reserveDevice(r: DeviceRow, ctx: DeviceCtx, start: () => void, deps = deviceActionDeps) {
  const ip = reserveAddress(r);
  if (!ip) {
    deps.toast('Enter a valid IP address (e.g. 192.168.1.50)', 'error');
    return false;
  }
  const client = writableRouter(r, ctx, deps);
  if (!client) return false;
  start();
  try {
    await deps.reserveIp(r.mac, ip, r.name, r.reserveId, client);
    deps.toast(`Static IP ${ip} set for ${r.name}`);
    return true;
  } catch (e) {
    deps.toast(failText('Could not set the static IP', e), 'error');
    return false;
  }
}

export async function unreserveDevice(r: DeviceRow, ctx: DeviceCtx, start: () => void, deps = deviceActionDeps) {
  if (!r.reserveId) return false;
  const client = writableRouter(r, ctx, deps);
  if (!client) return false;
  start();
  try {
    await deps.removeReservation(r.reserveId, client);
    deps.toast(`Static IP removed for ${r.name}`, 'info');
    return true;
  } catch (e) {
    deps.toast(failText('Could not remove the static IP', e), 'error');
    return false;
  }
}

export async function renameDeviceAt(
  r: DeviceRow,
  name: string,
  ctx: DeviceCtx,
  start: () => void,
  deps = deviceActionDeps
) {
  const client = writableRouter(r, ctx, deps);
  if (!client) return false;
  start();
  try {
    const note = await deps.renameDevice(r.mac, name, r.reserveId, client);
    deps.toast(note ? `Device renamed. ${note}` : 'Device renamed');
    return true;
  } catch (e) {
    deps.toast(failText('Could not rename the device', e), 'error');
    return false;
  }
}

export async function wakeDevice(r: DeviceRow, deps = deviceActionDeps) {
  try {
    await deps.wake(r.mac);
    deps.toast(`Wake signal sent to ${r.name}`);
  } catch (e) {
    deps.toast(failText('Could not wake the device (the "etherwake" package must be installed)', e), 'error');
  }
}

/** Disconnect a Wi-Fi client on the AP hosting it. */
export async function kickDevice(r: FleetDeviceRow, gatewayIp: string, deps = deviceActionDeps) {
  if (!r.ifname) return false;
  try {
    await deps.kickClient(r.ifname, r.mac, clientForAp(r.apIp, gatewayIp));
    deps.toast(`Disconnected ${r.name} from Wi-Fi`);
    return true;
  } catch {
    deps.toast('Could not disconnect Wi-Fi client', 'error');
    return false;
  }
}
