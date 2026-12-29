<script lang="ts">
  import { tr } from '../../lib/i18n';
  // OpenVPN server instances found in /etc/config/openvpn: on/off and remove.
  import { session } from '../../lib/stores';
  import { deleteOvpn, setOvpnEnabled, type OvpnInstance } from '../../lib/vpn';
  import Icon from '../Icon.svelte';

  interface Props {
    serverOvpn: OvpnInstance[];
    busy: boolean;
    run: (fn: () => Promise<void>, ok: string) => Promise<boolean>;
  }
  let { serverOvpn, busy, run }: Props = $props();
</script>

{#if !serverOvpn.length}
  <div class="panel">
    <div class="panel-b">
      <p class="hint u-m-0">
        {tr('vpnServerOvpn.noOpenvpnServerInstanceFound', 'No OpenVPN server instance found in')} <span class="mono">/etc/config/openvpn</span>.
      </p>
    </div>
  </div>
{/if}
{#each serverOvpn as o, i (i)}
  <div class="panel u-max-w-780 u-mb-16">
    <div class="panel-b u-flex u-items-center u-gap-14 u-flex-wrap">
      <div class="devicon"><Icon name="i-vpn" size={22} /></div>
      <div class="u-flex-1 u-min-w-160">
        <b>{o.name}</b>
        <span class="statechip {o.enabled ? 'st-ok' : 'st-sched'} u-ml-6">
          {o.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}
        </span>
        <div class="hint">{tr('vpnServerOvpn.openvpn', 'OpenVPN · {role}', { role: o.role })}</div>
      </div>
      <label class="toggle">
        <input
          type="checkbox"
          checked={o.enabled}
          disabled={$session.readOnly}
          onchange={(e) => run(() => setOvpnEnabled(o.id, e.currentTarget.checked), 'Saved')}
        /><span class="track"></span><span class="knob"></span>
      </label>
      {#if !$session.readOnly}<button
          class="btn sm"
          onclick={() => run(() => deleteOvpn(o.id), 'Removed')}
          disabled={busy}
        >
          <Icon name="i-trash" size={14} />
          {tr('common.remove', 'Remove')}
        </button>{/if}
    </div>
  </div>
{/each}
