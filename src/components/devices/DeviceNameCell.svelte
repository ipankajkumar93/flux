<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → Device column: icon, name (renamed in place), MAC, signal and what limits apply.
  import type { DeviceRow, getDeviceStatusBadges } from '../../lib/devices';
  import type { FleetDeviceRow } from '../../lib/fleet';
  import { session } from '../../lib/stores';
  import Icon from '../Icon.svelte';

  interface Props {
    r: FleetDeviceRow;
    badges: ReturnType<typeof getDeviceStatusBadges>;
    busy: boolean;
    /** MAC of the row being renamed ('' for none). */
    editing: string;
    draftName: string;
    onStartRename: (r: DeviceRow) => void;
    onSaveRename: (r: FleetDeviceRow) => void;
  }
  let {
    r,
    badges,
    busy,
    editing = $bindable(),
    draftName = $bindable(),
    onStartRename,
    onSaveRename
  }: Props = $props();
</script>

<div class="cname">
  <span class="mi"><Icon name={r.kind} size={17} /></span>
  <span>
    {#if editing === r.mac}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <span class="renamebox" onclick={(e) => e.stopPropagation()}>
        <input
          class="nameden"
          type="text"
          bind:value={draftName}
          aria-label={tr('common.deviceName', 'Device name')}
          placeholder={tr('common.deviceName', 'Device name')}
          spellcheck="false"
        />
        <button class="btn sm" onclick={() => onSaveRename(r)} disabled={busy}>{tr('common.save', 'Save')}</button>
        <button
          class="btn icon-only ghost"
          title={tr('common.cancel', 'Cancel')}
          onclick={() => (editing = '')}
          disabled={busy}
        >
          ✕
        </button>
      </span>
    {:else}
      <b class:offline={!r.online}>{r.name}</b>
      {#if !$session.readOnly}
        <button
          class="renamebtn"
          title={tr('devicesTable.renameDevice', 'Rename device')}
          aria-label={tr('devicesTable.renameDevice', 'Rename device')}
          onclick={(e) => {
            e.stopPropagation();
            onStartRename(r);
          }}
        >
          <Icon name="i-edit" size={13} />
        </button>
      {/if}
    {/if}
    <small class="mono">
      {r.mac}{#if !r.online}
        {tr('devicesTable.offline', '· offline')}{/if}{#if r.signalDbm != null}
        {tr('devicesTable.dbm', '· {signalDbm} dBm', { signalDbm: r.signalDbm })}{/if}
    </small>
    {#if badges.length}
      <div class="dev-flags">
        {#each badges as b, i (i)}
          <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
        {/each}
      </div>
    {/if}
  </span>
</div>

<style>
  b.offline {
    color: var(--muted);
  }
  .renamebtn {
    background: none;
    border: 0;
    color: var(--muted);
    cursor: pointer;
    padding: 2px 5px;
    opacity: 0.75;
    vertical-align: middle;
    border-radius: 6px;
  }
  .renamebtn:hover {
    opacity: 1;
    color: var(--hover-ink);
    background: var(--hover-bg);
  }
  .renamebox {
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }
  .nameden {
    min-width: 140px;
    padding: 5px 8px;
    font-size: 14px;
  }
</style>
