<script lang="ts">
  import ApIotCreate from './ApIotCreate.svelte';
  import ApIotNets from './ApIotNets.svelte';
  import Loading from '../Loading.svelte';
  // Beacon Wi-Fi tab → IoT Wi-Fi (Monitored AP): isolated IoT networks, their policy and subnet.
  import { type IotSnapshot } from '../../lib/iot';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    iotSnap: IotSnapshot | null;
    loadingIot: boolean;
    iotAllowWan: boolean;
    iotAllowLanToIot: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let {
    client,
    beaconLabel,
    iotSnap,
    loadingIot,
    iotAllowWan = $bindable(),
    iotAllowLanToIot = $bindable(),
    syncBackAfterMutation
  }: Props = $props();

  let iotShowCreate = $state(false);
</script>

{#if loadingIot}
  <Loading at="ap-iot" />
{:else if !iotSnap || !iotSnap.nets.length || iotShowCreate}
  <ApIotCreate
    {client}
    {beaconLabel}
    bind:iotAllowWan
    bind:iotAllowLanToIot
    bind:iotShowCreate
    {syncBackAfterMutation}
  />
{:else}
  <ApIotNets
    {client}
    {beaconLabel}
    {iotSnap}
    bind:iotAllowWan
    bind:iotAllowLanToIot
    bind:iotShowCreate
    {syncBackAfterMutation}
  />
{/if}
