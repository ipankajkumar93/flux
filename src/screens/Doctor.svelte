<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { runDoctor, overall, type Finding, type Severity } from '../lib/doctor';
  import { go } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';

  let findings = $state<Finding[]>([]);
  let busy = $state(true);

  // Opening the page runs the checks without the third-party public-IP lookup (CGNAT check
  // uses an IP you already looked up); pressing "Re-run" is the explicit action that allows it.
  async function run(allowPublicIpLookup = false) {
    busy = true;
    try {
      findings = await runDoctor(0, { allowPublicIpLookup });
    } finally {
      busy = false;
    }
  }
  onMount(() => run(false));

  /** "page" or "page/tab". */
  const openScreen = (at: string) => {
    const [id = '', ...tabs] = at.split('/');
    go(id, ...tabs);
  };

  let status = $derived(overall(findings));
  let issueCount = $derived(findings.filter((f) => f.severity !== 'ok').length);
  const chipClass: Record<Severity, string> = { ok: 'st-ok', warn: 'st-sched', crit: 'st-paused' };
  const chipLabel: Record<Severity, string> = { ok: 'Healthy', warn: 'Warning', crit: 'Critical' };
  const iconName: Record<Severity, string> = { ok: 'i-check', warn: 'i-warn', crit: 'i-err' };
  const headline: Record<Severity, string> = {
    ok: 'Everything looks healthy.',
    warn: 'A few things worth a look.',
    crit: 'Something needs attention.'
  };
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('doctor.aQuickReadOnlyHealth', 'A quick, read-only health check of your router. Nothing is changed.')}</p>
  </div>
  <button class="btn" onclick={() => run(true)} disabled={busy}><Icon name="i-refresh" size={14} /> {busy ? tr('common.checking', 'Checking…') : tr('doctor.reRun', 'Re-run')}</button>
</div>

<div class="panel">
  <div class="panel-h">
    <h2>{busy ? tr('common.checking', 'Checking…') : headline[status]}</h2>
    {#if !busy && findings.length}
      <span class="statechip {chipClass[status]} u-ml-auto">
        {tr('doctor.checks2', '{v}{count} checks', { v: issueCount ? `${issueCount} ${issueCount === 1 ? 'issue' : 'issues'} · ` : '', count: findings.length })}
      </span>
    {:else}
      <span class="sub">{tr('doctor.checks', '{count} checks', { count: findings.length })}</span>
    {/if}
  </div>
  <div class="panel-b doc-list">
    {#if !findings.length && busy}
      <div class="u-grid u-gap-10">
        <div class="skel u-h-52"></div>
        <div class="skel u-h-52"></div>
      </div>
    {:else}
      {#each findings as f (f.id)}
        <div class="devrow2 doc-row">
          <span class="ic doc-ic {chipClass[f.severity]}"><Icon name={iconName[f.severity]} size={18} /></span>
          <div class="doc-main">
            <div class="doc-title">
              <b>{f.title}</b>
              <span class="statechip {chipClass[f.severity]}">{chipLabel[f.severity]}</span>
            </div>
            {#if f.detail}<div class="hint mono doc-detail">{f.detail}</div>{/if}
          </div>
          {#if f.screen && f.severity !== 'ok'}
            <button class="btn sm doc-open" onclick={() => openScreen(f.screen!)}>{tr('common.open2', 'Open ›')}</button>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
</div>

<LuciMap maxWidth="none" rows={[
  { what: 'Health checks (read-only) — verify WAN, Wi-Fi, DHCP, DNS, firewall & time in LuCI', luci: 'Status → Overview (or Network → Interfaces / Wireless / Firewall)' }
]} />

<style>
  /* Message fills all available space; status pill stays aligned on the right before any Open button. */
  .doc-list { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 10px; }
  .doc-list > :global(*) { grid-column: 1 / -1; }
  .doc-list .doc-row { display: grid; grid-template-columns: subgrid; margin-bottom: 0; align-items: start; }
  .doc-ic.st-ok { background: var(--good-soft); border-color: color-mix(in srgb, var(--good) 28%, var(--line)); }
  .doc-ic.st-ok :global(svg) { color: var(--good-text); }
  .doc-ic.st-sched { background: var(--warn-soft); border-color: color-mix(in srgb, var(--warn) 28%, var(--line)); }
  .doc-ic.st-sched :global(svg) { color: var(--warn-text); }
  .doc-ic.st-paused { background: var(--crit-soft); border-color: color-mix(in srgb, var(--crit) 28%, var(--line)); }
  .doc-ic.st-paused :global(svg) { color: var(--crit-text); }
  .doc-main { grid-column: 2 / 4; display: grid; grid-template-columns: subgrid; min-width: 0; }
  /* as tall as the 38px .devrow2 .ic, so the title centres on the icon; detail text flows below */
  .doc-title { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; align-items: center; min-height: 38px; }
  .doc-title .statechip { justify-self: start; }
  .doc-detail { grid-column: 1 / -1; margin-top: 4px; white-space: pre-wrap; word-break: break-word; line-height: 1.45; }
  .doc-open { grid-column: 4; }
  /* Phones: the state goes under the title, still in one line down the list. */
  @media (max-width: 640px) {
    .doc-list { grid-template-columns: auto minmax(0, 1fr); }
    .doc-main { grid-column: 2; }
    .doc-title { gap: 4px; }
    .doc-open { grid-column: 2; justify-self: start; }
  }
</style>
