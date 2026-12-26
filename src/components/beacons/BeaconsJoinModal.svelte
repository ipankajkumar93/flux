<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (standalone router): join an existing mesh as an Adopted AP or a Monitored AP.
  import Modal from '../Modal.svelte';
  import BeaconsJoinChoose from './BeaconsJoinChoose.svelte';
  import BeaconsMonitorIp from './BeaconsMonitorIp.svelte';
  import BeaconsAdoptForm from './BeaconsAdoptForm.svelte';
  import BeaconsJoinActions from './BeaconsJoinActions.svelte';
  import { AP_SUGGESTED_IP, DEFAULT_NETMASK, OPENWRT_LAN_IP } from '../../lib/defaults';
  import type { ApState } from '../../lib/apMode';
  import { checkBeaconIpConflict } from '../../lib/meshCrypto';
  import {
    adoptJoinProblem,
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
    unwrapJoinSecret,
    type JoinSecret,
    type JoinUi
  } from '../../lib/beaconsJoinRun';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isIpv4 } from '../../lib/validate';
  import {
    joinModalTitle,
    prefillFromApState,
    prefillFromPreview,
    type JoinPreview,
    type JoinStep,
    type MeshInfo
  } from '../../lib/beaconsView';

  interface Props {
    meshInfo: MeshInfo;
    apState: ApState | null;
    clockBanner: ClockSyncResult | null;
    joinModalOpen: boolean;
    joinCodeInput: string;
    joinKeyInput: string;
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
    joinKeyInput = $bindable(),
    joining = $bindable(),
    previewingJoin = $bindable(),
    promoting,
    load
  }: Props = $props();

  let joinPreview = $state<JoinPreview | null>(null);
  let joinStep = $state<JoinStep>('choose');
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
      joinKeyInput = '';
    },
    load: (forceRefresh, silent) => load(forceRefresh, silent)
  };

  /** The trimmed code and key, or null when no code was pasted (after telling the user). */
  function pastedCode(): { codeVal: string; keyVal: string } | null {
    const codeVal = joinCodeInput.trim();
    if (!codeVal) toast(tr('beaconsJoinModal.pasteTheJoinCodeFirst', 'Paste the join code first'), 'error');
    return codeVal ? { codeVal, keyVal: joinKeyInput.trim() } : null;
  }

  /** The Join code unwrapped with the pasted secret, or null (after telling the user why). */
  function unwrapSecret(code: string, secret: string): JoinSecret | null {
    const u = unwrapJoinSecret(code, secret);
    if (!u.ok) toast(u.message, 'error');
    return u.ok ? u.secret : null;
  }

  export async function openJoinModal() {
    if ($session.readOnly || joining || promoting || previewingJoin) return;
    const codeVal = joinCodeInput.trim();
    const keyVal = joinKeyInput.trim();
    const secretProblem = joinSecretProblem(codeVal, keyVal);
    if (secretProblem) {
      toast(secretProblem, 'error');
      return;
    }

    previewingJoin = true;
    try {
      const out = await previewJoin(codeVal, keyVal, Boolean($session.readOnly));
      const clk = out.clock;
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected') toast(clk.message, 'info');
      if (out.kind !== 'ok') {
        toast(out.kind === 'blocked' ? clk.message : out.message, 'error');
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
      // Only the Gateway's own password (carried inside an FM5P code) may be pre-filled. Falling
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
    const pasted = pastedCode();
    if (!pasted) return;
    if (!meshInfo?.monitor_join) {
      toast(tr('beaconsJoinModal.updateFluxMeshOnThis', 'Update flux-mesh on this router before using Monitor mode so Wi-Fi settings stay unchanged.'), 'error');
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

    const secret = unwrapSecret(pasted.codeVal, pasted.keyVal);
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
      toast(errorText(err, tr('beaconsJoinModal.couldNotAddRouterAs', 'Could not add router as Monitored AP')), 'error');
    } finally {
      joining = false;
    }
  }
  async function runAdoptJoin() {
    if ($session.readOnly || joining) return;
    const pasted = pastedCode();
    if (!pasted) return;
    const cleanIp = apIp.trim();
    const cleanGw = apGw.trim();
    const problem = adoptJoinProblem(review, apProto, cleanIp, cleanGw);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    const netChanged = adoptChangesNetwork(alreadyAp, apState, cleanIp, cleanGw, apProto);

    const secret = unwrapSecret(pasted.codeVal, pasted.keyVal);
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
      toast(errorText(err, tr('beaconsJoinModal.couldNotAdoptRouterInto', 'Could not adopt router into mesh')), 'error');
    } finally {
      joining = false;
    }
  }
</script>

<Modal
  open={joinModalOpen}
  title={joinModalTitle(joinStep)}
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

  {#snippet actions()}
    <div class="u-flex u-gap-10 u-justify-flex-end u-flex-wrap u-w-100p">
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
  {/snippet}
</Modal>
