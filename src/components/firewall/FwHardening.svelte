<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Flow offloading, SYN-flood protection and invalid-packet dropping.
  import type { FwDefaults } from '../../lib/firewall';
  import { session } from '../../lib/stores';
  import { hardwareNotUsed, offloadConflicts, type OffloadFacts } from '../../lib/offload';
  import Help from '../Help.svelte';
  import Notice from '../Notice.svelte';

  interface Props {
    defaults: FwDefaults;
    /** The switches as they are saved. */
    saved: FwDefaults;
    /** What else is on; null until it is read. */
    facts: OffloadFacts | null;
    busy: boolean;
    onApply: () => void;
  }
  let { defaults = $bindable(), saved, facts, busy, onApply }: Props = $props();

  const conflicts = $derived(offloadConflicts(defaults, facts));
</script>

<div class="panel">
  <div class="panel-h"><h2>{tr('fwHardening.performanceHardening', 'Performance & Hardening')}</h2></div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('fwHardening.softwareFlowOffloading', 'Software Flow Offloading')}<Help
          text={tr('fwHardening.speedsUpRoutingOnGigabit', 'Speeds up routing on gigabit connections by bypassing full netfilter inspection for established flows. Note: incompatible with SQM SQM on some builds.')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={defaults.flowOffload} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if defaults.flowOffload}
      <div class="form-row">
        <div class="lbl">
          {tr('fwHardening.hardwareFlowOffloading', 'Hardware Flow Offloading')}<Help
            text={tr('fwHardening.offloadsNatRoutingToSupported', 'Offloads NAT/routing to supported switch/SoC hardware (e.g. MediaTek PPE). Disable if you use SQM or per-IP accounting.')}
          />
        </div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={defaults.hwOffload} disabled={$session.readOnly} /><span class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
      </div>
    {/if}
    {#if conflicts.length}
      <Notice class="u-mt-12">
        <b>{tr('fwHardening.offloadTakes', 'Flow offloading affects what is on:')}</b>
        {#each conflicts as c (c)}<div>{c}</div>{/each}
      </Notice>
    {/if}
    {#if defaults.hwOffload && hardwareNotUsed(saved, facts)}
      <Notice tone="info" class="u-mt-12">
        <b>{tr('fwHardening.hardwareNotUsed', 'The hardware is not used.')}</b>
        {tr('fwHardening.hardwareNotUsedWhy', 'This router, or one of its connections, does not support it. The router offloads in software only.')}
      </Notice>
    {/if}
    <div class="form-row">
      <div class="lbl">
        {tr('fwHardening.synFloodProtection', 'SYN-flood protection')}<Help text={tr('fwHardening.guardsTheRouterAgainstTcp', 'Guards the router against TCP SYN flood denial-of-service attacks.')} />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={defaults.synFlood} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row u-border-0">
      <div class="lbl">{tr('fwHardening.dropInvalidPackets', 'Drop invalid packets')}<Help text={tr('fwHardening.dropsMalformedOrOutOf', 'Drops malformed or out-of-state packets early.')} /></div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={defaults.dropInvalid} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onApply} disabled={busy}>{tr('common.apply', 'Apply')}</button>
      </div>{/if}
  </div>
</div>
