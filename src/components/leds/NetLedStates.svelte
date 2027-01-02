<script lang="ts">
  // What a light with only one colour shows for each state and what it means; the current state is marked.
  import { tr } from '../../lib/i18n';
  import { NET_LED_STATES, type NetLedState } from '../../lib/netLed';

  let { lit }: { lit: NetLedState | null } = $props();

  const names: Record<NetLedState, string> = {
    online: tr('netLed.steady', 'Steady: internet works'),
    nonet: tr('netLed.slowBlink', 'Slow blink: no internet'),
    down: tr('netLed.fastBlink', 'Fast blink: no connection')
  };
</script>

<ul>
  {#each NET_LED_STATES as s (s)}
    <li class:lit={lit === s} aria-current={lit === s ? 'true' : undefined}>
      <span class="bulb {s}" aria-hidden="true"></span>{names[s]}
    </li>
  {/each}
</ul>

<style>
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 0 0 0 -10px;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 10px;
    border: 1px solid transparent;
    border-radius: 999px;
    font-size: 12.5px;
    color: var(--ink-dim);
  }
  li.lit {
    border-color: var(--line);
    background: var(--panel-2);
    color: var(--ink);
    font-weight: 700;
  }
  .bulb {
    flex: 0 0 auto;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--dot-good);
  }
  .bulb.nonet {
    animation: net-led-blink 2s steps(1) infinite;
  }
  .bulb.down {
    animation: net-led-blink 0.6s steps(1) infinite;
  }
  @keyframes net-led-blink {
    50% {
      opacity: 0.15;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bulb {
      animation: none;
    }
  }
</style>
