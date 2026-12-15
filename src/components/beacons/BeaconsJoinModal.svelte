<script lang="ts">
  // Beacons (standalone router): join an existing mesh as an Adopted AP or a Monitored AP.
  import Modal from '../Modal.svelte';
  import BeaconsJoinChoose from './BeaconsJoinChoose.svelte';
  import BeaconsMonitorIp from './BeaconsMonitorIp.svelte';
  import BeaconsAdoptForm from './BeaconsAdoptForm.svelte';
  import BeaconsJoinActions from './BeaconsJoinActions.svelte';
  import { AP_SUGGESTED_IP, DEFAULT_NETMASK, OPENWRT_LAN_IP } from '../../lib/defaults';
  import type { ApState } from '../../lib/apMode';
  import { checkBeaconIpConflict, unwrapJoinCodeEnvelope } from '../../lib/meshCrypto';
  import {
    adoptAddressProblem,
    adoptChangesNetwork,
    adoptReview,
    joinSecretProblem,
    monitorIpPlan
  } from '../../lib/beaconsJoin';
  import type { ClockSyncResult } from '../../lib/timeSync';
  import {
    executeAdoptJoin,
    executeMonitorJoin,
    previewJoin,
    type JoinSecret,
    type JoinUi
  } from '../../lib/beaconsJoinRun';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isIpv4 } from '../../lib/validate';
  import {
    conflictText,
    prefillFromApState,
    prefillFromPreview,
    type JoinPreview,
    type MeshInfo
  } from '../../lib/beaconsView';

  interface Props {
    meshInfo: MeshInfo;
    apState: ApState | null;
    clockBanner: ClockSyncResult | null;
    joinModalOpen: boolean;
    joinCodeInput: string;
    joinPinInput: string;
    joining: boolean;
    previewingJoin: boolean;
    promoting: boolean;
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
  }

  let {
    meshInfo,
    apState,
    clockBanner = $bindable(),
    joinModalOpen = $bindable(),
    joinCodeInput = $bindable(),
    joinPinInput = $bindable(),
    joining = $bindable(),
    previewingJoin = $bindable(),
    promoting,
    load
  }: Props = $props();

  let joinPreview = $state<JoinPreview | null>(null);
  let joinStep = $state<'choose' | 'adopt' | 'monitor_conflict'>('choose');
  // Adopt review & edit state (§0.E2)
  let apProto = $state<'static' | 'dhcp'>('static');
  let apIp = $state(AP_SUGGESTED_IP);
  let apGw = $state(OPENWRT_LAN_IP);
  let editApIp = $state(false);
  let editApGw = $state(false);
  let allowForeignGw = $state(false);
  // Monitor IP conflict + default-ON clock/country & password sync state
  let monitorIp = $state(AP_SUGGESTED_IP);
  let monitorSyncTimeAndCountry = $state(true);
  let syncGatewayPassword = $state(true);
  let gatewaySyncPasswordInput = $state('');

  let review = $derived(adoptReview(joinPreview, apProto, apIp, apGw, allowForeignGw));
  let alreadyAp = $derived(Boolean(joinPreview?.already_ap_mode || apState?.currentMode === 'wired_ap'));
  let monitorIpConflict = $derived(
    joinPreview ? checkBeaconIpConflict(monitorIp, joinPreview.main_ip, joinPreview.mask, joinPreview.used_ips) : 'ok'
  );

  const joinUi: JoinUi = {
    toast,
    closeAndClear: () => {
      joinModalOpen = false;
      joinCodeInput = '';
      joinPinInput = '';
    },
    load: (forceRefresh, silent) => load(forceRefresh, silent)
  };

  /** The Join code unwrapped with the pasted secret, or null (after telling the user why). */
  function unwrapSecret(code: string, secret: string): JoinSecret | null {
    const unwrapped = unwrapJoinCodeEnvelope(code, secret);
    if (!unwrapped.ok) {
      toast(unwrapped.message || "That join code or PIN isn't valid", 'error');
      return null;
    }
    return { joinCode: unwrapped.joinCode, pin: unwrapped.pin || secret };
  }

  export async function openJoinModal() {
    if ($session.readOnly || joining || promoting || previewingJoin) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    const secretProblem = joinSecretProblem(codeVal, pinVal, meshInfo?.pin_crypto);
    if (secretProblem) {
      toast(secretProblem, 'error');
      return;
    }

    previewingJoin = true;
    try {
      const out = await previewJoin(codeVal, pinVal, Boolean($session.readOnly));
      const clk = out.clock;
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected') toast(clk.message, 'info');
      if (out.kind === 'blocked') {
        toast(clk.message, 'error');
        return;
      }
      if (out.kind === 'invalid') {
        toast(out.message, 'error');
        return;
      }
      joinPreview = out.preview;
      if (out.preview) {
        const pre = prefillFromPreview(out.preview, apState);
        ({ apProto, apIp, apGw, monitorIp } = pre);
        editApIp = pre.editAp;
        editApGw = pre.editAp;
        allowForeignGw = false;
      } else {
        // Legacy fallback when router runs older flux.mesh without preview_join
        if (apState) ({ apProto, apIp, apGw } = prefillFromApState(apState));
        editApIp = true;
        editApGw = true;
      }

      monitorSyncTimeAndCountry = true;
      // Only the Gateway's own password (carried inside an FM4P code) may be pre-filled. Falling
      // back to this router's sign-in password labelled it "Gateway password" and re-set root to the
      // value it already had (seen on hardware: "password for root changed" with no real sync).
      gatewaySyncPasswordInput = out.gwPassword;
      syncGatewayPassword = Boolean(gatewaySyncPasswordInput);
      joinStep = 'choose';
      joinModalOpen = true;
    } finally {
      previewingJoin = false;
    }
  }

  function cancelJoinModal() {
    if (joining) return;
    if (joinStep === 'adopt' || joinStep === 'monitor_conflict') {
      joinStep = 'choose';
      return;
    }
    joinModalOpen = false;
  }
  async function runMonitorJoin(bypassConflictCheck = false) {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    if (!codeVal) {
      toast('Paste the join code first', 'error');
      return;
    }
    if (!meshInfo?.monitor_join) {
      toast('Update flux-mesh on this router before using Monitor mode so Wi-Fi settings stay unchanged.', 'error');
      return;
    }

    if (!bypassConflictCheck && joinPreview && joinPreview.ip_conflict !== 'ok') {
      monitorIp = joinPreview.suggested_ip;
      joinStep = 'monitor_conflict';
      return;
    }

    const { changingIp, nextIp, problem } = monitorIpPlan(
      bypassConflictCheck,
      monitorIp,
      joinPreview,
      apState?.lanIp || ''
    );
    if (problem) {
      toast(problem, 'error');
      return;
    }

    const secret = unwrapSecret(codeVal, pinVal);
    if (!secret) return;

    joining = true;
    try {
      await executeMonitorJoin(
        {
          secret,
          syncTimeAndCountry: monitorSyncTimeAndCountry,
          password: { enabled: syncGatewayPassword, password: gatewaySyncPasswordInput },
          lanMove: changingIp && joinPreview ? { ip: nextIp, mask: joinPreview.mask || DEFAULT_NETMASK } : null
        },
        joinUi
      );
    } catch (err) {
      toast(errorText(err, 'Could not add router as Monitored AP'), 'error');
    } finally {
      joining = false;
    }
  }
  async function runAdoptJoin() {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    if (!codeVal) {
      toast('Paste the join code first', 'error');
      return;
    }
    if (review.invalid) {
      toast(conflictText(review.ipConflict) || 'Resolve LAN IP / Gateway validation errors first', 'error');
      return;
    }

    const cleanIp = apIp.trim();
    const cleanGw = apGw.trim();
    const netChanged = adoptChangesNetwork(alreadyAp, apState, cleanIp, cleanGw, apProto);
    const addrProblem = adoptAddressProblem(apProto, cleanIp, cleanGw);
    if (addrProblem) {
      toast(addrProblem, 'error');
      return;
    }

    const secret = unwrapSecret(codeVal, pinVal);
    if (!secret) return;

    joining = true;
    try {
      await executeAdoptJoin(
        {
          secret,
          password: { enabled: syncGatewayPassword, password: gatewaySyncPasswordInput },
          apState,
          netChanged,
          proto: apProto,
          ip: cleanIp,
          gw: cleanGw,
          preview: joinPreview
        },
        joinUi
      );
    } catch (err) {
      toast(errorText(err, 'Could not adopt router into mesh'), 'error');
    } finally {
      joining = false;
    }
  }
</script>

<Modal
  open={joinModalOpen}
  title={joinStep === 'adopt'
    ? 'Adopt router (Wired Access Point)'
    : joinStep === 'monitor_conflict'
      ? 'Resolve Monitored AP IP conflict'
      : 'Add router to mesh'}
  busy={joining}
  onConfirm={() => {
    if (joinStep === 'adopt') void runAdoptJoin();
  }}
  onCancel={cancelJoinModal}
>
  {#if joinStep === 'choose'}
    <BeaconsJoinChoose
      {joinPreview}
      {joining}
      bind:monitorSyncTimeAndCountry
      bind:syncGatewayPassword
      bind:gatewaySyncPasswordInput
    />
  {:else if joinStep === 'monitor_conflict'}
    <BeaconsMonitorIp {joinPreview} {joining} bind:monitorIp {monitorIpConflict} />
  {:else}
    <BeaconsAdoptForm
      {joinPreview}
      {apState}
      {joining}
      bind:apProto
      bind:apIp
      bind:apGw
      bind:editApIp
      bind:editApGw
      bind:allowForeignGw
      adoptIpConflict={review.ipConflict}
      adoptGwDiffers={review.gwDiffers}
    />
  {/if}

  <div slot="actions" style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;width:100%">
    <BeaconsJoinActions
      bind:joinStep
      {joining}
      monitorIpReady={monitorIpConflict === 'ok' && isIpv4(monitorIp.trim())}
      adoptInvalid={review.invalid}
      {alreadyAp}
      {runMonitorJoin}
      {runAdoptJoin}
      {cancelJoinModal}
    />
  </div>
</Modal>
