<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless → Unified Wi-Fi → "Separate Wi-Fi per Band": the networks on the air that not every band broadcasts,
  // so the first tab never looks as if there were no Wi-Fi yet. Editing happens on the band's own tab.
  import { ENC_OPTIONS, type WifiRadio } from '../../lib/wireless';
  import { bandOnlyNetworks } from '../../lib/wirelessView';

  interface Props {
    radios: WifiRadio[];
    onOpen: (radio: number, ssid: number) => void;
  }
  let { radios, onOpen }: Props = $props();

  const rows = $derived(bandOnlyNetworks(radios));
</script>

{#if rows.length}
  <div class="panel band-nets">
    <div class="panel-h">
      <h2>
        {tr('wifiBandNetworks.separatePerBand', 'Separate Wi-Fi per Band')}
        <span class="cnt-pill">{rows.length}</span>
      </h2>
    </div>
    <div class="panel-b">
      {#each rows as n (`${n.radio}:${n.ssid}`)}
        <div class="net">
          <div class="who">
            <b>{n.name}</b>
            {#if n.off}<span class="statechip st-off">{tr('common.off', 'Off')}</span>{/if}
            <div class="hint mono">
              {n.band} · {ENC_OPTIONS.find((e) => e.v === n.encryption)?.label ?? n.encryption}
            </div>
          </div>
          <button class="btn sm" type="button" onclick={() => onOpen(n.radio, n.ssid)}>
            {tr('wifiBandNetworks.openBand', 'Open {band}', { band: n.band })}
          </button>
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .band-nets {
    max-width: 820px;
    margin: 0 auto 16px;
  }
  .net {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .net:first-child {
    padding-top: 0;
  }
  .net:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }
  .who {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
