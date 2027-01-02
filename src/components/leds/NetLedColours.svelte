<script lang="ts">
  // The colour of the internet status light for each state. Only colours this light can make are offered.
  import { tr } from '../../lib/i18n';
  import {
    NET_LED_STATES,
    ownYellow,
    type NetLedColour,
    type NetLedColours,
    type NetLedState,
    type StatusLight
  } from '../../lib/netLed';

  interface Props {
    light: StatusLight;
    can: NetLedColour[];
    colours: NetLedColours;
    /** The colours stay on instead of blinking. */
    steady: boolean;
    lit: NetLedState | null;
    disabled: boolean;
    onpick: (state: NetLedState, colour: NetLedColour) => void;
  }
  let { light, can, colours, steady, lit, disabled, onpick }: Props = $props();

  const states: Record<NetLedState, string> = {
    online: tr('netLed.online', 'Internet works'),
    nonet: tr('netLed.nonet', 'No internet'),
    down: tr('netLed.down', 'No connection')
  };
  /** What the maker calls the yellow LED: amber and orange ones look different from yellow. */
  const yellow = $derived.by(() => {
    const own = ownYellow(light);
    if (own === 'amber') return tr('netLed.amber', 'Amber');
    return own === 'orange' ? tr('netLed.orange', 'Orange') : tr('netLed.yellowName', 'Yellow');
  });
  const names = $derived<Record<NetLedColour, string>>({
    green: tr('netLed.greenName', 'Green'),
    yellow,
    red: tr('netLed.redName', 'Red'),
    blue: tr('netLed.blue', 'Blue'),
    purple: tr('netLed.purple', 'Purple'),
    cyan: tr('netLed.cyan', 'Cyan'),
    white: tr('netLed.white', 'White')
  });
</script>

<ul>
  {#each NET_LED_STATES as s (s)}
    <li class:lit={lit === s} aria-current={lit === s ? 'true' : undefined}>
      <span class="bulb {colours[s]}" class:steady aria-hidden="true"></span>
      <label for="net-led-{s}">{states[s]}</label>
      <select
        id="net-led-{s}"
        value={colours[s]}
        {disabled}
        onchange={(e) => onpick(s, e.currentTarget.value as NetLedColour)}
      >
        {#each can as c (c)}<option value={c}>{names[c]}</option>{/each}
      </select>
    </li>
  {/each}
</ul>

<style>
  ul {
    display: grid;
    gap: 8px;
    flex: 1 1 100%;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  @media (min-width: 1100px) {
    ul {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    font-size: 13px;
    color: var(--ink-dim);
  }
  li.lit {
    background: var(--panel-2);
    color: var(--ink);
    font-weight: 700;
  }
  label {
    flex: 1 1 auto;
  }
  select {
    flex: 0 0 auto;
    width: 104px;
  }
  .bulb {
    flex: 0 0 auto;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--dot-good);
  }
  .bulb.yellow {
    background: var(--led-yellow);
  }
  .bulb.red {
    background: var(--dot-crit);
  }
  .bulb.blue {
    background: var(--led-blue);
  }
  .bulb.purple {
    background: var(--violet);
  }
  .bulb.cyan {
    background: var(--led-cyan);
  }
  .bulb.white {
    background: var(--led-white);
    box-shadow: 0 0 0 1px var(--ink-dim);
  }
  /* Like the light itself: it blinks slowly or stays on. The highlighted row is the state it shows now. */
  .bulb:not(.steady) {
    animation: net-led-colour 1.4s steps(1) infinite;
  }
  @keyframes net-led-colour {
    50% {
      opacity: 0.15;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bulb:not(.steady) {
      animation: none;
    }
  }
</style>
