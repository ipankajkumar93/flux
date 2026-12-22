<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The three operation modes as selectable cards; the router's current one is tagged Active.
  import type { ApState } from '../../lib/apMode';
  import { isWirelessMode, type ApCard } from '../../lib/accessPointView';
  import Icon from '../Icon.svelte';

  interface Props {
    card: ApCard;
    currentMode: ApState['currentMode'];
  }
  let { card = $bindable(), currentMode }: Props = $props();
</script>

<div class="ap-modes">
  <button type="button" class="ap-mode" class:on={card === 'router'} onclick={() => (card = 'router')}>
    <div class="ap-mode-top">
      <span class="hcard-ic tone-good" aria-hidden="true"><Icon name="i-wan" size={18} /></span>
      <strong>{tr('common.gateway', 'Gateway')}</strong>
      {#if currentMode === 'router'}<span class="ap-tag">{tr('common.active', 'Active')}</span>{/if}
    </div>
    <p>{tr('apModeCards.handlesYourInternetConnectionGives', 'Handles your internet connection, gives IP addresses (DHCP), and runs the firewall.')}</p>
  </button>

  <button type="button" class="ap-mode" class:on={card === 'wired'} onclick={() => (card = 'wired')}>
    <div class="ap-mode-top">
      <span class="hcard-ic tone-cyan" aria-hidden="true"><Icon name="i-lan" size={18} /></span>
      <strong>{tr('apModeCards.wiredAccessPoint', 'Wired Access Point')}</strong>
      {#if currentMode === 'wired_ap'}<span class="ap-tag">{tr('common.active', 'Active')}</span>{/if}
    </div>
    <p>{tr('apModeCards.connectByEthernetCableTo', 'Connect by Ethernet cable to your Gateway. Extends Wi-Fi & LAN ports on the same network.')}</p>
  </button>

  <button type="button" class="ap-mode" class:on={card === 'wireless'} onclick={() => (card = 'wireless')}>
    <div class="ap-mode-top">
      <span class="hcard-ic tone-violet" aria-hidden="true"><Icon name="i-wifi" size={18} /></span>
      <strong>{tr('apModeCards.wirelessApBridge', 'Wireless AP / Bridge')}</strong>
      {#if isWirelessMode(currentMode)}<span class="ap-tag">{tr('common.active', 'Active')}</span>{/if}
    </div>
    <p>{tr('apModeCards.connectWirelesslyToYourGateway', 'Connect wirelessly to your Gateway (same-network WDS bridge or universal routed repeater).')}</p>
  </button>
</div>

<style>
  .ap-modes {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 12px;
    margin: 0 auto 18px;
    max-width: 760px;
  }
  .ap-mode {
    text-align: left;
    padding: 15px 16px;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: 0.15s;
  }
  .ap-mode:not(.on):hover {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--hover-bg);
  }
  .ap-mode.on {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--accent-soft);
  }
  .ap-mode-top {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .ap-mode-top .hcard-ic {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    flex-shrink: 0;
  }
  .ap-mode-top strong {
    font-size: 15.5px;
  }
  .ap-mode p {
    margin: 0;
    font-size: 13.5px;
    color: var(--ink-dim);
    line-height: 1.45;
  }
  .ap-tag {
    margin-left: auto;
    font-size: 11.5px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel);
    color: var(--good-text);
    border: 1px solid color-mix(in srgb, var(--good) 40%, var(--line));
  }
  @media (max-width: 720px) {
    .ap-modes {
      grid-template-columns: 1fr;
    }
  }
</style>
