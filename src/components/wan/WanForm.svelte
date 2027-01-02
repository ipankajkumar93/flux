<script lang="ts">
  import { tr } from '../../lib/i18n';
  // WAN settings: connection type, PPPoE / static fields, DNS, advanced (device, ISP VLAN, MAC, MTU).
  const uid = $props.id();
  import { EXAMPLE } from '../../lib/defaults';
  import { go, session } from '../../lib/stores';
  import { formatSubnetRange, isIpv4, isIpv6, isNetmask } from '../../lib/validate';
  import type { WanCfg } from '../../lib/wan';
  import { isOtherProto, mtuWarning, pppoePasswordHint, wanProtoChoices } from '../../lib/wanView';
  import DnsPresetPicker from '../DnsPresetPicker.svelte';
  import Help from '../Help.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import Notice from '../Notice.svelte';

  interface Props {
    cfg: WanCfg;
    wanDevices: string[];
    dirty: boolean;
    busy: boolean;
    onReview: () => void;
  }
  let { cfg = $bindable(), wanDevices, dirty, busy, onReview }: Props = $props();
  const mtuNote = $derived(mtuWarning(cfg.mtu));
</script>

<div class="panel u-max-w-720">
  <div class="panel-b">
    {#if cfg.wifiUplink}
      <Notice role="note">
        {tr('wanForm.thisRouterGetsItsInternet', 'This router gets its internet over Wi-Fi from')} <b>{cfg.wifiUplink}</b>{tr('wanForm.changeThatNetworkIn', '. Change that network in')}
        <button type="button" class="link-btn" onclick={() => go('wi-fi-mesh', 'extend-wi-fi')}>{tr('wanForm.extendWiFi', 'Extend Wi-Fi')}</button>{tr('wanForm.ispVlanMacCloningAnd', '; ISP VLAN, MAC cloning and PPPoE do not apply here.')}
      </Notice>
    {/if}
    <div class="form-row">
      <div class="lbl">
        {tr('wanForm.connectionType', 'Connection type')}<Help
          text={tr('wanForm.dhcpAutomaticMostCableFiber', 'DHCP = automatic (most cable/fiber). PPPoE = DSL/fiber with ISP login. Static = fixed IP from your ISP.')}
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
        <div class="lbl">
          <label for="{uid}-ppp-user">{tr('common.username', 'Username')}</label><Help
            text={tr('wanForm.thePppoeSignInName', 'The PPPoE sign-in name from your ISP.')}
          />
        </div>
        <div class="ctl">
          <input
            id="{uid}-ppp-user"
            type="text"
            autocomplete="off"
            bind:value={cfg.username}
            class="u-w-min-300-100p u-min-w-0"
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <div class="form-row">
        <label class="lbl" for="{uid}-ppp-pass">{tr('common.password', 'Password')}</label>
        <div class="ctl">
          <PasswordInput
            id="{uid}-ppp-pass"
            bind:value={cfg.password}
            policy={false}
            placeholder={pppoePasswordHint(cfg)}
            autocomplete="new-password"
            style="width:min(300px,100%);min-width:0"
            disabled={$session.readOnly ?? false}
          />
        </div>
      </div>
    {:else if cfg.proto === 'static'}
      <div class="form-row">
        <div class="lbl">{tr('common.ipAddress', 'IP address')}</div>
        <div class="ctl">
          <input type="text" bind:value={cfg.ipaddr} placeholder={EXAMPLE.wanIp} disabled={$session.readOnly} />
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('common.subnetMask', 'Subnet mask')}</div>
        <div class="ctl"><input type="text" bind:value={cfg.netmask} disabled={$session.readOnly} /></div>
      </div>
      {#if isIpv4(cfg.ipaddr) && isNetmask(cfg.netmask)}
        <div class="form-row">
          <div class="lbl">{tr('wanForm.subnetRange', 'Subnet range')}</div>
          <div class="ctl"><span class="mono hint">{formatSubnetRange(cfg.ipaddr, cfg.netmask)}</span></div>
        </div>
      {/if}
      <div class="form-row">
        <div class="lbl">{tr('common.gatewayAddress', 'Gateway address')}</div>
        <div class="ctl">
          <input type="text" bind:value={cfg.gateway} placeholder={EXAMPLE.wanGw} disabled={$session.readOnly} />
        </div>
      </div>
    {/if}

    <DnsPresetPicker
      bind:useIsp={cfg.peerdns}
      bind:servers={cfg.dns}
      ispLabel={tr('wanForm.useIspSDns', 'Use ISP\'s DNS')}
      presetHelp={tr('wanForm.whichDnsServersThisRouter', 'Which DNS servers this router itself asks: the ones your ISP hands out, or a provider you choose.')}
      serversLabel={tr('wanForm.customDnsServers', 'Custom DNS servers')}
      serversHelp={tr('wanForm.disabledWhileUsingYourIsp', 'Disabled while using your ISP\'s DNS. Pick Custom or a provider above to enter IPv4 or IPv6 servers.')}
      validate={(d) => isIpv4(d) || isIpv6(d)}
      disabled={$session.readOnly}
    />

    <details class="adv u-mt-8">
      <summary>{cfg.wifiUplink ? tr('wanForm.advancedWanMtu', 'Advanced WAN (MTU)') : tr('wanForm.advancedWanIspVlanMac', 'Advanced WAN (ISP VLAN, MAC Clone, MTU)')}</summary>
      <div class="advb">
        {#if !cfg.wifiUplink}
          <div class="form-row">
            <div class="lbl">
              {tr('wanForm.wanDevice', 'WAN device')}<Help text={tr('wanForm.physicalEthernetOrDsaPort', 'Physical Ethernet or DSA port used for this WAN connection.')} />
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
                  placeholder={tr('wanForm.eth1', 'eth1')}
                  disabled={$session.readOnly}
                />
              {/if}
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              {tr('wanForm.ispVlanId8021q', 'ISP VLAN ID (802.1Q)')}<Help
                text={tr('wanForm.requiredBySomeFiberIsps', 'Required by some fiber ISPs (e.g. 10, 35, 100, 835). Leave blank if not required.')}
              />
            </div>
            <div class="ctl">
              <input
                type="text"
                bind:value={cfg.vlanId}
                placeholder={tr('common.none', 'none')}
                class="u-min-w-100"
                disabled={$session.readOnly}
              /><span class="hint">{tr('wanForm.on', 'on {v}', { v: cfg.device || 'wan device' })}</span>
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              {tr('wanForm.cloneMacAddress', 'Clone MAC address')}<Help
                text={tr('wanForm.useASpecificMacAddress', 'Use a specific MAC address if your ISP locks service to your old router\'s MAC.')}
              />
            </div>
            <div class="ctl">
              <input
                type="text"
                class="mono u-w-min-260-100p u-min-w-0"
                bind:value={cfg.macaddr}
                placeholder={tr('wanForm.defaultHardwareMac', 'default hardware MAC')}
                disabled={$session.readOnly}
              />
            </div>
          </div>
        {/if}
        <div class="form-row u-border-0">
          <div class="lbl">
            MTU<Help text={tr('wanForm.maximumPacketSize1500Standard', 'Maximum packet size (1500 standard, 1492 typical PPPoE). Leave blank for default.')} />
          </div>
          <div class="ctl">
            <input
              type="text"
              class="mono u-min-w-100"
              bind:value={cfg.mtu}
              placeholder="1500"
              disabled={$session.readOnly}
            />
          </div>
        </div>
        {#if mtuNote}
          <Notice tone="warn" class="u-mt-8">{mtuNote}</Notice>
        {/if}
      </div>
    </details>

    {#if !$session.readOnly}
      <div class="form-actions">
        <button class="btn primary" onclick={onReview} disabled={!dirty || busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button>
      </div>
    {/if}
  </div>
</div>
