<script lang="ts">
  // LED Config > Internet status light (lib/netLed.ts). The three states are always shown, so it is clear what
  // the light will do before it is turned on. A change is saved at once; the router confirms it.
  import { onDestroy, untrack } from 'svelte';
  import { ask } from '../../lib/ask';
  import { errorText } from '../../lib/errors';
  import { tr } from '../../lib/i18n';
  import {
    NET_LED_STATES,
    TEST_STEP_MS,
    lightLabel,
    lightOf,
    loadNetLed,
    pickColour,
    readNetLedNow,
    saveNetLed,
    stateColours,
    statusLights,
    tellAccessPoints,
    testNetLed,
    type NetLedColour,
    type NetLedColours as Colours,
    type NetLedNow,
    type NetLedSetting,
    type NetLedState,
    type NetLedStyle
  } from '../../lib/netLed';
  import { session } from '../../lib/stores';
  import type { LedCfg, SysfsLedInfo } from '../../lib/system';
  import { toast } from '../../lib/toast';
  import Help from '../Help.svelte';
  import NetLedColours from './NetLedColours.svelte';
  import NetLedStates from './NetLedStates.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    hwLeds: SysfsLedInfo[];
    rules: LedCfg[];
    /** Goes up when the page changed all LEDs at once: read again. */
    rev: number;
    inUse: string[] | null;
  }
  let { hwLeds, rules, rev, inUse = $bindable() }: Props = $props();

  const POLL_MS = 5_000;

  let saved = $state<NetLedSetting | null>(null);
  let now = $state<NetLedNow | null>(null);
  let failed = $state('');
  /** Until the first answer: the card may still come. */
  let reading = $state(true);
  let main = $state('');
  let style = $state<NetLedStyle>('colour');
  let chosen = $state<Partial<Colours>>({});
  let busy = $state(false);
  let testing = $state<NetLedState | null>(null);
  let gone = false;

  const lights = $derived(statusLights(hwLeds));
  const light = $derived(lightOf(lights, main) ?? lights[0]);
  /** An Adopted AP: on/off, style and colours come from the Gateway. */
  const follows = $derived(Boolean(now?.gateway));
  /** The router knows best what its light can show; until it says so, the LED names tell. */
  const can = $derived(now?.main === light?.main && now?.can.length ? now.can : (light?.can ?? []));
  const colours = $derived(light ? stateColours({ ...light, can }, follows ? now?.colours : chosen) : null);
  /** On by default, but a router without a free light to pick has nothing on. */
  const on = $derived(follows ? now?.state !== 'off' : Boolean(saved?.on && (saved.main || !now || now.works)));
  const lit = $derived.by((): NetLedState | null => {
    if (testing) return testing;
    if (!on || saved?.dark || !now?.works || now.state === 'checking' || now.state === 'off') return null;
    return now.state;
  });

  /** Only what the switch and the marked state in the row below do not already say. */
  const chip = $derived.by((): { cls: string; text: string } | null => {
    if (follows) return { cls: 'st-ok', text: tr('common.managedByGateway', 'Managed by Gateway') };
    if (!on) return null;
    if (saved?.dark) return { cls: 'st-off', text: tr('netLed.dark', 'Dark: all LEDs are off') };
    if (!now) return { cls: 'st-paused', text: tr('netLed.notRunning', 'Not running') };
    return now.state === 'checking' ? { cls: 'st-off', text: tr('netLed.checking', 'Checking') } : null;
  });

  async function load() {
    try {
      const s = await loadNetLed();
      const n = s ? await readNetLedNow() : null;
      saved = s;
      now = n;
      const cur = lightOf(lights, s?.main || n?.main || '');
      inUse = on && cur ? [...cur.leds] : null;
      main = cur?.main ?? lights[0]?.main ?? '';
      if (s) {
        style = n?.gateway ? n.style : s.style;
        chosen = s.colours;
      }
      failed = '';
    } catch (e) {
      failed = errorText(e, tr('netLed.unreadable', 'Could not read the internet status light.'));
    } finally {
      reading = false;
    }
  }
  $effect(() => {
    void rev;
    untrack(() => void load());
  });

  const timer = setInterval(async () => {
    if (document.hidden || busy || testing || !(on || follows)) return;
    const n = await readNetLedNow().catch(() => now); // one missed read is not a stopped service
    if (gone || busy) return;
    now = n;
    if (n?.gateway) style = n.style;
  }, POLL_MS);
  onDestroy(() => {
    gone = true;
    clearInterval(timer);
  });

  async function mayTake(): Promise<boolean> {
    const rule = rules.find((r) => light?.leds.includes(r.sysfs) && !inUse?.includes(r.sysfs));
    if (!rule) return true;
    const answer = await ask({
      title: tr('netLed.takeTitle', 'Use this light for the internet status?'),
      paragraphs: [
        tr(
          'netLed.takeText',
          'The LED rule "{name}" already uses it. The rule stays saved, but waits while the internet status light is on. It comes back when you turn this off.',
          { name: rule.name }
        )
      ],
      confirmLabel: tr('netLed.take', 'Use this light')
    });
    return answer.confirmed;
  }

  /** null = an Adopted AP: only the light changes. */
  async function save(want: boolean | null) {
    if (!light || busy) return;
    busy = true;
    try {
      if (want !== false && !(await mayTake())) return;
      await saveNetLed(want, light, style, chosen);
      const aps = want === null ? 0 : await tellAccessPoints();
      const done =
        want === false
          ? tr('netLed.turnedOff', 'Internet status light turned off')
          : tr('netLed.turnedOn', 'The light shows your internet status');
      toast(aps ? `${done}. ${tr('netLed.apsFollow', 'Your Adopted APs do the same.')}` : done, 'success');
    } catch (e) {
      toast(errorText(e, tr('netLed.saveFailed', 'Could not change the internet status light')), 'error');
    } finally {
      await load(); // show what the router has, not what was asked
      busy = false;
    }
  }
  /** While it is on, another light or style is used at once; while it is off, it is only the choice for later. */
  function changed() {
    if (follows) void save(null);
    else if (on) void save(true);
  }
  function changedLight() {
    chosen = {}; // another light may not have these colours
    changed();
  }
  function pick(state: NetLedState, colour: NetLedColour) {
    if (!colours) return;
    chosen = pickColour(colours, state, colour);
    changed();
  }
  async function toggle(e: Event & { currentTarget: HTMLInputElement }) {
    const box = e.currentTarget;
    await save(box.checked);
    box.checked = on;
  }

  async function test() {
    busy = true;
    try {
      await testNetLed();
      for (const s of NET_LED_STATES) {
        if (gone) return;
        testing = s;
        await new Promise((r) => setTimeout(r, TEST_STEP_MS));
      }
    } catch (e) {
      toast(errorText(e, tr('netLed.testFailed', 'Could not start the light test')), 'error');
    } finally {
      testing = null;
      busy = false;
    }
  }
</script>

{#if reading}
  <Loading at="internet-light" />
{:else if failed}
  <div class="panel net-led">
    <div class="panel-h"><h2>{tr('netLed.title', 'Internet status light')}</h2></div>
    <div class="panel-b">
      <p class="u-m-0-0-8" role="alert">{failed}</p>
      <button class="btn sm" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if saved}
  <div class="panel net-led">
    <div class="net-led-row">
      <h2>
        {tr('netLed.title', 'Internet status light')}<Help
          text={tr(
            'netLed.help',
            'The router checks its connection every 10 seconds with a ping to 1.1.1.1 or 9.9.9.9 (or your own test address from Speed & Uptime) and shows the result on one light. A change shows after about 20 seconds. No connection means the modem or router in front of this one does not answer. Choose a colour for each state and press Test to see all three on the router: many colours are two LEDs together and look different on every router. Blinking and Steady show the same colours: one blinks slowly, the other stays on. If some colours are hard to tell apart, choose others for the three states. Adopted APs use the same colours as their Gateway.'
          )}
        />
      </h2>
      {#if light}
        {#if chip}<span class="statechip {chip.cls}" role="status">{chip.text}</span>{/if}
        {#if light.colour}
          <select
            class="net-led-style"
            aria-label={tr('netLed.style', 'Shown as')}
            bind:value={style}
            onchange={changed}
            disabled={busy || follows || $session.readOnly}
          >
            <option value="colour">{tr('netLed.styleBlinking', 'Blinking')}</option>
            <option value="steady">{tr('netLed.styleSteady', 'Steady')}</option>
          </select>
        {/if}
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('netLed.title', 'Internet status light')}
            checked={on}
            disabled={busy || follows || $session.readOnly}
            onchange={toggle}
          /><span class="track"></span><span class="knob"></span>
        </label>
      {/if}
    </div>
    <div class="net-led-row">
      {#if !light}
        <p class="hint u-m-0">{tr('netLed.noLight', 'This router has no light that Flux can use for this.')}</p>
      {:else}
        {#if light.colour && colours}
          <NetLedColours
            {light}
            {can}
            {colours}
            steady={style === 'steady'}
            {lit}
            disabled={busy || follows || !!$session.readOnly}
            onpick={pick}
          />
        {:else}
          <NetLedStates {lit} />
        {/if}
        <div class="net-led-opts">
          {#if lights.length > 1}
            <select
              aria-label={tr('netLed.light', 'Light')}
              bind:value={main}
              onchange={changedLight}
              disabled={busy || $session.readOnly}
            >
              {#each lights as l (l.id)}<option value={l.main}>{lightLabel(l)}</option>{/each}
            </select>
          {/if}
          {#if on && now?.works && !saved.dark && !$session.readOnly}
            <button class="btn sm" type="button" onclick={test} disabled={busy}>{tr('netLed.test', 'Test')}</button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .net-led {
    width: 100%;
    max-width: 820px;
    margin: 0 auto 18px;
  }
  .net-led-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 12px 20px;
  }
  .net-led-row + .net-led-row {
    padding-top: 0;
  }
  h2 {
    margin: 0 auto 0 0;
    font-size: 15.5px;
  }
  .net-led-style {
    min-width: 0;
    margin-right: 8px;
  }
  .net-led-opts {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .net-led-opts select {
    min-width: 0;
    max-width: 100%;
  }
  @media (max-width: 480px) {
    h2 {
      flex: 1 1 100%;
    }
    .net-led-row .toggle {
      margin-left: auto;
    }
  }
</style>
