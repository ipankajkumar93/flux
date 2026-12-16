<script lang="ts">
  // WAN settings: connection type, PPPoE / static fields, DNS, advanced (device, ISP VLAN, MAC, MTU).
  import { EXAMPLE } from '../../lib/defaults';
  import { go, session } from '../../lib/stores';
  import { formatSubnetRange, isIpv4, isIpv6, isNetmask } from '../../lib/validate';
  import type { WanCfg } from '../../lib/wan';
  import { isOtherProto, wanProtoChoices } from '../../lib/wanView';
  import DnsPresetPicker from '../DnsPresetPicker.svelte';
  import Help from '../Help.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    cfg: WanCfg;
    wanDevices: string[];
    dirty: boolean;
    busy: boolean;
    onReview: () => void;
  }
  let { cfg = $bindable(), wanDevices, dirty, busy, onReview }: Props = $props();
</script>

<div class="panel" style="max-width:720px">
  <div class="panel-b">
    {#if cfg.wifiUplink}
      <div class="top-banner" role="note" style="margin:0 0 12px">
        <span>
          This router gets its internet over Wi-Fi from <b>{cfg.wifiUplink}</b>. Change that network in
          <button type="button" class="link-btn" onclick={() => go('hub-wifi', 'extend')}>Extend Wi-Fi</button>; ISP
          VLAN, MAC cloning and PPPoE do not apply here.
        </span>
      </div>
    {/if}
    <div class="form-row">
      <div class="lbl">
        Connection type<Help
          text="DHCP = automatic (most cable/fiber). PPPoE = DSL/fiber with ISP login. Static = fixed IP from your ISP."
        />
      </div>
      <div class="ctl">
        <select bind:value={cfg.proto} disabled={$session.readOnly}>
          {#each wanProtoChoices(cfg) as p (p.v)}<option value={p.v}>{p.label}</option>{/each}
          {#if isOtherProto(cfg.proto)}<option value={cfg.proto}>{cfg.proto}</option>{/if}
        </select>
      </div>
    </div>

    {#if cfg.proto === 'pppoe'}
      <div class="form-row">
        <div class="lbl">Username<Help text="The PPPoE sign-in name from your ISP." /></div>
        <div class="ctl">
          <input
            type="text"
            bind:value={cfg.username}
            style="width:min(300px,100%);min-width:0"
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Password</div>
        <div class="ctl">
          <PasswordInput
            bind:value={cfg.password}
            style="width:min(300px,100%);min-width:0"
            disabled={$session.readOnly ?? false}
          />
        </div>
      </div>
    {:else if cfg.proto === 'static'}
      <div class="form-row">
        <div class="lbl">IP address</div>
        <div class="ctl">
          <input type="text" bind:value={cfg.ipaddr} placeholder={EXAMPLE.wanIp} disabled={$session.readOnly} />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Subnet mask</div>
        <div class="ctl"><input type="text" bind:value={cfg.netmask} disabled={$session.readOnly} /></div>
      </div>
      {#if isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask)}
        <div class="form-row">
          <div class="lbl">Subnet range</div>
          <div class="ctl"><span class="mono hint">{formatSubnetRange(cfg.ipaddr, cfg.netmask)}</span></div>
        </div>
      {/if}
      <div class="form-row">
        <div class="lbl">Gateway address</div>
        <div class="ctl">
          <input type="text" bind:value={cfg.gateway} placeholder={EXAMPLE.wanGw} disabled={$session.readOnly} />
        </div>
      </div>
    {/if}

    <DnsPresetPicker
      bind:useIsp={cfg.peerdns}
      bind:servers={cfg.dns}
      ispLabel="Use ISP's DNS"
      presetHelp="Which DNS servers this router itself asks: the ones your ISP hands out, or a provider you choose."
      serversLabel="Custom DNS servers"
      serversHelp="Disabled while using your ISP's DNS. Pick Custom or a provider above to enter IPv4 or IPv6 servers."
      validate={(d) => isIpv4(d) || isIpv6(d)}
      disabled={$session.readOnly}
    />

    <details class="adv" style="margin-top:8px">
      <summary>{cfg.wifiUplink ? 'Advanced WAN (MTU)' : 'Advanced WAN (ISP VLAN, MAC Clone, MTU)'}</summary>
      <div class="advb">
        {#if !cfg.wifiUplink}
          <div class="form-row">
            <div class="lbl">
              WAN device<Help text="Physical Ethernet or DSA port used for this WAN connection." />
            </div>
            <div class="ctl">
              {#if wanDevices.length}
                <select class="mono" bind:value={cfg.device} disabled={$session.readOnly}>
                  {#each wanDevices as dev, i (i)}<option value={dev}>{dev}</option>{/each}
                </select>
              {:else}
                <input
                  type="text"
                  class="mono"
                  bind:value={cfg.device}
                  placeholder="eth1"
                  disabled={$session.readOnly}
                />
              {/if}
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              ISP VLAN ID (802.1Q)<Help
                text="Required by some fiber ISPs (e.g. 10, 35, 100, 835). Leave blank if not required."
              />
            </div>
            <div class="ctl">
              <input
                type="text"
                bind:value={cfg.vlanId}
                placeholder="none"
                style="min-width:100px"
                disabled={$session.readOnly}
              /><span class="hint">on {cfg.device || 'wan device'}</span>
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              Clone MAC address<Help
                text="Use a specific MAC address if your ISP locks service to your old router's MAC."
              />
            </div>
            <div class="ctl">
              <input
                type="text"
                class="mono"
                bind:value={cfg.macaddr}
                placeholder="default hardware MAC"
                style="width:min(260px,100%);min-width:0"
                disabled={$session.readOnly}
              />
            </div>
          </div>
        {/if}
        <div class="form-row" style="border:0">
          <div class="lbl">
            MTU<Help text="Maximum packet size (1500 standard, 1492 typical PPPoE). Leave blank for default." />
          </div>
          <div class="ctl">
            <input
              type="text"
              class="mono"
              bind:value={cfg.mtu}
              placeholder="1500"
              style="min-width:100px"
              disabled={$session.readOnly}
            />
          </div>
        </div>
      </div>
    </details>

    {#if !$session.readOnly}
      <div class="form-actions">
        <button class="btn primary" onclick={onReview} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button>
      </div>
    {/if}
  </div>
</div>
