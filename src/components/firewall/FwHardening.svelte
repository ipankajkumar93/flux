<script lang="ts">
  // Flow offloading, SYN-flood protection and invalid-packet dropping.
  import type { FwDefaults } from '../../lib/firewall';
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';

  interface Props {
    defaults: FwDefaults;
    busy: boolean;
    onApply: () => void;
  }
  let { defaults = $bindable(), busy, onApply }: Props = $props();
</script>

<div class="panel">
  <div class="panel-h"><h2>Performance &amp; Hardening</h2></div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        Software Flow Offloading<Help
          text="Speeds up routing on gigabit connections by bypassing full netfilter inspection for established flows. Note: incompatible with SQM QoS on some builds."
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
          Hardware Flow Offloading<Help
            text="Offloads NAT/routing to supported switch/SoC hardware (e.g. MediaTek PPE). Disable if you use SQM or per-IP accounting."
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
    <div class="form-row">
      <div class="lbl">
        SYN-flood protection<Help text="Guards the router against TCP SYN flood denial-of-service attacks." />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={defaults.synFlood} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row" style="border:0">
      <div class="lbl">Drop invalid packets<Help text="Drops malformed or out-of-state packets early." /></div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={defaults.dropInvalid} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onApply} disabled={busy}>Apply</button>
      </div>{/if}
  </div>
</div>
