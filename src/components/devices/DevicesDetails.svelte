<script lang="ts">
  import { tr } from '../../lib/i18n';
  // What the Devices screen reads and writes on the router.
  import LuciMap from '../LuciMap.svelte';
</script>

<details class="adv u-max-w-900">
  <summary>{tr('common.advancedDetails', 'Advanced details')}</summary>
  <div class="advb">
    <b>{tr('devices.discovery', 'Discovery')}</b>
    {tr('devices.merges', 'merges')} <span class="mono">luci-rpc.getHostHints</span>,
    <span class="mono">{tr('devices.getdhcpleases', 'getDHCPLeases')}</span>,
    <span class="mono">/proc/net/arp</span>{tr('devices.and', ', and')}
    <span class="mono">{tr('devices.hostapd', 'hostapd.*')}</span>.
    <b>{tr('common.staticIp', 'Static IP')}</b>
    {tr('devices.writesA', 'writes a')} <span class="mono">{tr('devices.configHost', 'config host')}</span>
    {tr('devices.entryIn', 'entry in')}
    <span class="mono">/etc/config/dhcp</span>.
    <b>{tr('drawerActions.blockInternet', 'Block Internet')}</b>
    {tr('devices.writesA', 'writes a')} <span class="mono">{tr('devices.configRule', 'config rule')}</span>
    {tr('common.in', 'in')}
    <span class="mono">/etc/config/firewall</span>
    (<span class="mono">{tr('devices.srcLanDestWan', 'src lan → dest wan')}</span>, <span class="mono">src_mac</span>,
    <span class="mono">REJECT</span>).
    <b>{tr('common.kick', 'Kick')}</b>
    {tr('devices.calls', 'calls')}
    <span class="mono">{tr('devices.hostapdIfnameDelClient', 'hostapd.<ifname> del_client')}</span>.
    <b>{tr('common.wake', 'Wake')}</b>
    {tr('devices.runs', 'runs')} <span class="mono">{tr('devices.etherwake', 'etherwake')}</span>.
  </div>
</details>
<LuciMap
  maxWidth="900px"
  rows={[
    {
      what: 'Rename device or reserve / remove Static IP lease',
      luci: 'Network → DHCP → Leases',
      config: '/etc/config/dhcp'
    },
    {
      what: 'Block or unblock device internet access',
      luci: 'Network → Firewall → Traffic Rules',
      config: '/etc/config/firewall'
    },
    {
      what: 'Connected clients & signal stats',
      luci: 'Status → Overview → Associated Stations / Active DHCPv4 Leases'
    }
  ]}
/>
