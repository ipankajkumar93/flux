<script lang="ts">
  // One guest band: on/off, SSID, security, password, client isolation, QR and Apply.
  import type { GuestNet } from '../../lib/guest';
  import { guestNetDirty, guestWifiProblem } from '../../lib/guestView';
  import { session } from '../../lib/stores';
  import { bandEncOptions, pwStrength } from '../../lib/wireless';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    g: GuestNet;
    orig: GuestNet | undefined;
    busy: boolean;
    onQr: () => void;
    onApply: () => void;
  }
  let { g = $bindable(), orig, busy, onQr, onApply }: Props = $props();

  const st = $derived(pwStrength(g.key));
</script>

<div class="gcard" class:off={g.disabled}>
  <div class="gc-top">
    <b>{g.ssid || 'Guest'} · {g.bandLabel}</b>
    <div style="display:flex;align-items:center;gap:8px">
      <button class="btn icon-only" type="button" onclick={onQr} title="Share QR Code">
        <Icon name="i-qr" size={14} />
      </button>
      <label class="toggle">
        <input
          type="checkbox"
          checked={!g.disabled}
          disabled={$session.readOnly}
          onchange={(e) => {
            g.disabled = !e.currentTarget.checked;
          }}
        />
        <span class="track"></span><span class="knob"></span>
      </label>
    </div>
  </div>
  <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
    <div class="lbl">Network name (SSID)<Help text="The guest Wi-Fi name visitors see and join." /></div>
    <input type="text" bind:value={g.ssid} disabled={$session.readOnly} />
  </div>
  <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
    <div class="lbl">Security</div>
    <select bind:value={g.encryption} disabled={$session.readOnly}>
      {#each bandEncOptions(g.band, g.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
    </select>
  </div>
  {#if g.encryption !== 'none' && g.encryption !== 'owe'}
    <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
      <div class="lbl">Password <span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span></div>
      <PasswordInput bind:value={g.key} policy={true} style="width:100%" disabled={$session.readOnly ?? false} />
    </div>
  {/if}
  <div class="gc-meta">
    <label class="followlbl">
      <input type="checkbox" bind:checked={g.isolate} disabled={$session.readOnly} /> Client isolation
    </label>
    <Help text="When on, guest devices can't see or talk to each other — only the internet." />
  </div>
  {#if !$session.readOnly}
    <div style="display:flex;justify-content:flex-end">
      <button
        class="btn primary"
        onclick={onApply}
        disabled={!guestNetDirty(g, orig) || busy || Boolean(guestWifiProblem(g, orig))}
      >
        Apply
      </button>
    </div>
  {/if}
</div>

<style>
  .followlbl {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    color: var(--ink-dim);
  }
</style>
