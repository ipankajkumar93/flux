// Beacons → Join an existing mesh: the checks that run before a standalone router joins (pure).
import { tr } from './i18n';
import { checkBeaconIpConflict, isValidPairingPin, isValidSyncKey, joinSecretKind } from './meshCrypto';
import { isIpv4 } from './validate';
import type { ApState } from './apMode';
import { conflictText, type JoinPreview } from './beaconsView';

/**
 * Why the pasted secret cannot unlock the Join code, or '' when it can. FM4P codes need the sync key;
 * FM3 codes need the 8-digit PIN unless the router has no PIN crypto (older flux-mesh).
 */
export function joinSecretProblem(code: string, secret: string, pinCrypto: boolean | undefined): string {
  if (!code) return 'Paste the join code first';
  if (joinSecretKind(code) === 'sync_key') {
    return isValidSyncKey(secret) ? '' : 'Enter the 20-character sync key shown on the Gateway';
  }
  if (pinCrypto !== false && !isValidPairingPin(secret)) return 'Enter the 8-digit pairing PIN from the Gateway';
  return '';
}

export interface MonitorIpPlan {
  /** Join also moves this router to `nextIp` (only after the user resolved a conflict). */
  changingIp: boolean;
  nextIp: string;
  /** Why the join must not go ahead, or ''. */
  problem: string;
}

/** Whether joining as a Monitored AP also changes this router's LAN address, and whether that address is usable. */
export function monitorIpPlan(
  conflictResolved: boolean,
  monitorIp: string,
  preview: JoinPreview | null,
  lanIp: string
): MonitorIpPlan {
  const nextIp = monitorIp.trim();
  const currentIp = preview?.current_ip || lanIp;
  const changingIp = Boolean(conflictResolved && nextIp && nextIp !== currentIp);
  let problem = '';
  if (changingIp && !isIpv4(nextIp)) problem = tr('beaconsJoin.enterAValidIpv4Address', 'Enter a valid IPv4 address for this Monitored AP');
  else if (
    changingIp &&
    preview &&
    checkBeaconIpConflict(nextIp, preview.main_ip, preview.mask, preview.used_ips) !== 'ok'
  ) {
    problem = tr('beaconsJoin.chooseAnUnusedIpInside', 'Choose an unused IP inside the Gateway subnet or separate non-conflicting subnet');
  }
  return { changingIp, nextIp, problem };
}

/** Adopt must rewrite this router's network: it is not an AP yet, or its AP address/gateway/protocol changed. */
export function adoptChangesNetwork(
  alreadyAp: boolean,
  ap: Pick<ApState, 'lanIp' | 'lanGateway' | 'lanProto'> | null,
  ip: string,
  gw: string,
  proto: 'static' | 'dhcp'
): boolean {
  return !alreadyAp || Boolean(ap && (ip !== ap.lanIp || gw !== ap.lanGateway || proto !== ap.lanProto));
}

/** Why the static Adopt addresses cannot be used, or ''. */
export function adoptAddressProblem(proto: 'static' | 'dhcp', ip: string, gw: string): string {
  if (proto !== 'static') return '';
  if (!isIpv4(ip)) return 'Enter a valid router address';
  if (gw && !isIpv4(gw)) return 'Enter a valid Gateway address';
  return '';
}

export interface AdoptReview {
  /** checkBeaconIpConflict kind for the static address ('ok' when DHCP or no preview). */
  ipConflict: string;
  /** The typed gateway is not this mesh's Gateway. */
  gwDiffers: boolean;
  /** Adopt must not run until the user fixes the addresses (or confirms a foreign gateway). */
  invalid: boolean;
}

/** Live checks for the Adopt form. */
export function adoptReview(
  preview: JoinPreview | null,
  proto: 'static' | 'dhcp',
  ip: string,
  gw: string,
  allowForeignGw: boolean
): AdoptReview {
  const ipConflict =
    preview && proto === 'static' ? checkBeaconIpConflict(ip, preview.main_ip, preview.mask, preview.used_ips) : 'ok';
  const gwDiffers = Boolean(preview && proto === 'static' && gw.trim() && gw.trim() !== preview.main_ip);
  const invalid =
    proto === 'static' &&
    (!isIpv4(ip.trim()) || !isIpv4(gw.trim()) || ipConflict !== 'ok' || (gwDiffers && !allowForeignGw));
  return { ipConflict, gwDiffers, invalid };
}

/** Why Adopt cannot start yet: an unresolved review, then the static addresses; '' when ready. */
export function adoptJoinProblem(review: AdoptReview, proto: 'static' | 'dhcp', ip: string, gw: string): string {
  if (review.invalid) return conflictText(review.ipConflict) || 'Resolve LAN IP / Gateway validation errors first';
  return adoptAddressProblem(proto, ip, gw);
}
