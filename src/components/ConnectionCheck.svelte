<script lang="ts">
  // Connection check (TO_DO item 11): body of the Diagnostics "Connection check" tool. Runs only on the
  // button press: the ping and the name lookup leave the router (see src/lib/connectionCheck.ts).
  import { tr } from '../lib/i18n';
  import Icon from './Icon.svelte';
  import {
    runConnectionCheck,
    reportVerdict,
    stepName,
    STEP_ORDER,
    type ConnectionReport,
    type StepState
  } from '../lib/connectionCheck';
  import { DIAG_TARGETS } from '../lib/defaults';

  type Shown = StepState | 'idle' | 'running';

  let busy = $state(false);
  let report = $state<ConnectionReport | null>(null);
  const verdict = $derived(report ? reportVerdict(report) : null);

  async function run() {
    busy = true;
    try {
      report = await runConnectionCheck();
    } finally {
      busy = false;
    }
  }

  const stepOf = (id: (typeof STEP_ORDER)[number]) => report?.steps.find((s) => s.id === id);
  const shown = (id: (typeof STEP_ORDER)[number]): Shown => (busy ? 'running' : (stepOf(id)?.state ?? 'idle'));

  const CHIP: Record<Shown, string> = {
    pass: 'st-ok',
    fail: 'st-paused',
    unknown: 'st-sched',
    skipped: 'cc-chip-neutral',
    idle: 'cc-chip-neutral',
    running: 'cc-chip-neutral'
  };
  const chipText = (s: Shown) =>
    s === 'pass'
      ? tr('conncheck.statePass', 'OK')
      : s === 'fail'
        ? tr('conncheck.stateFail', 'Failed')
        : s === 'unknown'
          ? tr('conncheck.stateUnknown', 'Not checked')
          : s === 'skipped'
            ? tr('conncheck.stateSkipped', 'Skipped')
            : s === 'running'
              ? tr('common.checking', 'Checking…')
              : tr('conncheck.stateIdle', 'Not run');
  const VERDICT_ICON = { ok: 'i-check', fail: 'i-err', partial: 'i-warn' } as const;
  const headline = (v: 'ok' | 'fail' | 'partial') =>
    v === 'ok'
      ? tr('conncheck.verdictOk', 'Your internet connection works.')
      : v === 'fail'
        ? tr('conncheck.verdictFail', 'Found the problem. See what to do below.')
        : tr('conncheck.verdictPartial', 'No problem found, but some steps could not be checked.');
</script>

<p class="hint cc-intro">
  {tr(
    'conncheck.intro',
    'Tests cable, provider address, internet and name lookup in that order, and stops at the first problem. The router pings {ips} and looks up {host}.',
    { ips: DIAG_TARGETS.ip.join(', '), host: DIAG_TARGETS.host }
  )}
</p>
<button class="btn primary" type="button" onclick={run} disabled={busy}>
  {busy
    ? tr('common.checking', 'Checking…')
    : report
      ? tr('conncheck.again', 'Check again')
      : tr('conncheck.run', 'Check my connection')}
</button>

<div class="cc-result" aria-live="polite" aria-busy={busy}>
  {#if verdict && !busy}
    <div class="cc-verdict cc-v-{verdict}" role="status">
      <Icon name={VERDICT_ICON[verdict]} size={18} />
      <b>{headline(verdict)}</b>
    </div>
  {/if}

  <ol class="cc-steps">
    {#each STEP_ORDER as id, i (id)}
      {@const s = shown(id)}
      {@const step = busy ? undefined : stepOf(id)}
      <li class="cc-step cc-{s}">
        <span class="cc-dot" aria-hidden="true">
          {#if s === 'pass'}<Icon name="i-check" size={16} />
          {:else if s === 'fail'}<Icon name="i-x" size={16} />
          {:else if s === 'unknown'}<Icon name="i-warn" size={16} />
          {:else}{i + 1}{/if}
        </span>
        <div class="cc-body">
          <div class="cc-head">
            <b>{stepName(id)}</b>
            <span class="statechip {CHIP[s]}">{chipText(s)}</span>
          </div>
          {#if step}
            <div class="cc-text">{step.title}</div>
            {#if step.detail}<div class="hint mono cc-detail">{step.detail}</div>{/if}
            {#if step.advice && (s === 'fail' || s === 'unknown')}
              <div class="caution cc-advice"><Icon name="i-warn" size={16} /><span>{step.advice}</span></div>
            {/if}
          {/if}
        </div>
      </li>
    {/each}
  </ol>

  {#if report?.nat && !busy}
    <div class="caution cc-nat" role="note">
      <Icon name="i-warn" size={18} />
      <div>
        <b>
          {report.nat.kind === 'cgnat'
            ? tr('conncheck.natCgnatTitle', 'Shared provider address (carrier-grade NAT)')
            : tr('conncheck.natDoubleTitle', 'Another router in front of this one')}
        </b>
        <div>{report.nat.text}</div>
      </div>
    </div>
  {/if}
</div>

<style>
  .cc-intro {
    margin: 0 0 12px;
  }
  .cc-result {
    margin-top: 18px;
  }
  .cc-verdict {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    margin-bottom: 18px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line);
  }
  .cc-v-ok {
    background: var(--good-soft);
    color: var(--good-text);
  }
  .cc-v-fail {
    background: var(--crit-soft);
    color: var(--crit-text);
  }
  .cc-v-partial {
    background: var(--warn-soft);
    color: var(--warn-text);
  }
  .cc-steps {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .cc-step {
    position: relative;
    display: flex;
    gap: 14px;
    padding-bottom: 18px;
  }
  .cc-step:last-child {
    padding-bottom: 0;
  }
  /* connector between step dots */
  .cc-step:not(:last-child)::after {
    content: '';
    position: absolute;
    left: 15px;
    top: 36px;
    bottom: 4px;
    width: 2px;
    border-radius: 1px;
    background: var(--line);
  }
  .cc-step.cc-pass:not(:last-child)::after {
    background: color-mix(in srgb, var(--good) 45%, var(--line));
  }
  .cc-dot {
    flex: 0 0 auto;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 13px;
    font-weight: 700;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--muted);
  }
  .cc-pass .cc-dot {
    background: var(--good-soft);
    color: var(--good-text);
    border-color: color-mix(in srgb, var(--good) 35%, var(--line));
  }
  .cc-fail .cc-dot {
    background: var(--crit-soft);
    color: var(--crit-text);
    border-color: color-mix(in srgb, var(--crit) 35%, var(--line));
  }
  .cc-unknown .cc-dot {
    background: var(--warn-soft);
    color: var(--warn-text);
    border-color: color-mix(in srgb, var(--warn) 35%, var(--line));
  }
  .cc-skipped .cc-dot {
    border-style: dashed;
  }
  .cc-running .cc-dot {
    border-color: var(--accent);
    color: var(--accent);
  }
  .cc-body {
    flex: 1 1 auto;
    min-width: 0;
    padding-top: 5px;
  }
  .cc-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .cc-skipped .cc-head b,
  .cc-idle .cc-head b {
    color: var(--ink-dim);
  }
  .cc-text {
    margin-top: 3px;
  }
  .cc-detail {
    margin-top: 2px;
    word-break: break-word;
  }
  .cc-advice {
    margin: 10px 0 0;
    padding: 10px 12px;
  }
  .cc-nat {
    margin: 18px 0 0;
  }
  .cc-chip-neutral {
    background: var(--panel-2);
    color: var(--muted);
    border: 1px solid var(--line);
  }
</style>
