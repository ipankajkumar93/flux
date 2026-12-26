<script lang="ts">
  import { tr } from '../lib/i18n';
  // One router's physical ports (jacks with link/activity LEDs and speed bars) plus the detail of
  // the selected port. Used for the Gateway and every Beacon on the Overview "Physical Ports" card.
  import type { PortStatus } from '../lib/net';
  import { createPortLedStore, ledStyle } from '../lib/portLeds';
  import { signalBars } from '../lib/overview';
  import { formatPortTitle, isWanPort, portSpeedLabel, portTier } from '../lib/portView';

  interface Props {
    ports?: PortStatus[];
    wanDevice?: string;
    /** Ports that moved traffic since the previous sample. */
    active?: Record<string, boolean>;
    /** Label for a learned device MAC (name / IP when known). */
    labelForMac?: (mac: string) => string;
  }

  let {
    ports = [],
    wanDevice = '',
    active = {},
    labelForMac = (mac) => mac
  }: Props = $props();

  // Random-but-stable LED blink pattern per port (cosmetic; see lib/portLeds.ts).
  const portLed = createPortLedStore();
  let selectedPort = $state<string | null>(null);
  $effect.pre(() => {
    if (selectedPort && !ports.some((p) => p.name === selectedPort)) selectedPort = null;
  });
  let selected = $derived(selectedPort ? ports.find((p) => p.name === selectedPort) ?? null : null);
  const title = (name: string) => formatPortTitle(name, wanDevice);
</script>

<div class="port-rack">
  {#each ports as p (p.name)}
    {@const tier = portTier(p.up, p.speedMbps)}
    {@const spd = portSpeedLabel(p.up, p.speedMbps)}
    {@const pTitle = title(p.name)}
    {@const led = portLed(p.name)}
    {@const g = active[p.name] ? led.busy : led.idle}
    <button
      type="button"
      class="port-jack {tier.cls}"
      class:up={p.up}
      class:active={active[p.name]}
      class:sel={selectedPort === p.name}
      aria-expanded={selectedPort === p.name}
      onclick={() => { selectedPort = selectedPort === p.name ? null : p.name; }}
      title={tr('portRack.clickForMac', '{pTitle}: {v} — click for MAC', { pTitle, v: p.up ? `Connected${spd ? ` (${spd})` : ''}` : 'Disconnected' })}
      aria-label="{pTitle}: {p.up ? `Connected${spd ? ` at ${spd}` : ''}` : 'Disconnected'}"
    >
      <div class="port-leds" aria-hidden="true">
        <span class="pled pled-link" style={ledStyle('amber', led.amber)}></span>
        <span class="pled pled-act {g.cls}" style={ledStyle('green', g)}></span>
      </div>
      <svg class="port-socket" viewBox="0 0 46 40" aria-hidden="true">
        <rect x="2" y="2" width="42" height="36" rx="7" fill="var(--bg)" stroke="currentColor" stroke-width="2" />
        {#each [11, 15.8, 20.6, 25.4, 30.2, 35] as px, ki (ki)}
          <rect x={px} y="6" width="2.2" height="8" rx="1" fill={p.up ? 'var(--warn)' : 'var(--line)'} />
        {/each}
        <rect x="11" y="21" width="24" height="11" rx="2.5" fill="var(--panel-2)" stroke="var(--line)" stroke-width="1" />
      </svg>
      <span class="sig port-sig" aria-hidden="true">
        {#each signalBars(tier.bars) as on, bi (bi)}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}
      </span>
      <div class="port-lbl mono">
        <span class="pname" class:is-wan={isWanPort(p.name, wanDevice)}>{pTitle}</span>
        {#if spd}<span class="pspd">{spd}</span>{/if}
      </div>
    </button>
  {/each}
</div>

{#if selected}
  {@const sp = selected}
  {@const spSpd = portSpeedLabel(sp.up, sp.speedMbps)}
  {@const spTier = portTier(sp.up, sp.speedMbps)}
  <div class="port-detail" role="region" aria-label={tr('portRack.details', '{v} details', { v: title(sp.name) })}>
    <div class="port-detail-head">
      <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
        <b>{title(sp.name)}</b>
        <span class="hint mono">({sp.name})</span>
        <span class="statechip {sp.up ? `port-tier ${spTier.cls}` : 'st-paused'}">{sp.up ? (spSpd ? `${spSpd} · Connected` : tr('common.connected', 'Connected')) : tr('common.disconnected', 'Disconnected')}</span>
      </div>
      <button class="btn sm ghost u-min-w-auto u-h-28 u-p-0-10" type="button" onclick={() => (selectedPort = null)}>{tr('common.close', 'Close')}</button>
    </div>
    <div class="kv"><span class="l">{tr('portRack.portMacAddress', 'Port MAC address')}</span><span class="r mono">{sp.mac || '—'}</span></div>
    {#if !isWanPort(sp.name, wanDevice)}
      <div class="kv">
        <span class="l">{tr('portRack.connectedDeviceMac', 'Connected device MAC{v}', { v: sp.learnedMacs.length > 1 ? 's' : '' })}</span>
        <span class="r mono u-flex-column u-items-flex-end u-gap-2">
          {#if sp.learnedMacs.length}
            {#each sp.learnedMacs as lm, ki (ki)}<span>{labelForMac(lm)}</span>{/each}
          {:else}
            <span class="hint">{sp.up ? tr('portRack.noneLearnedYet', 'None learned yet') : tr('portRack.portDisconnected', 'Port disconnected')}</span>
          {/if}
        </span>
      </div>
    {/if}
  </div>
{/if}
