<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Name a person and choose their devices.
  interface Props {
    /** False: adding a new person. */
    editing: boolean;
    /** Draws a line above, when a list of people stands before it. */
    separated: boolean;
    devices: { mac: string; name: string }[];
    name: string;
    macs: string[];
    busy: boolean;
    onCancel: () => void;
    onSave: () => void;
  }
  let { editing, separated, devices, name = $bindable(), macs = $bindable(), busy, onCancel, onSave }: Props = $props();

  function toggleMac(mac: string) {
    const norm = mac.toUpperCase();
    macs = macs.includes(norm) ? macs.filter((m) => m !== norm) : [...macs, norm];
  }
</script>

<div class="pp-form" class:pp-sep={separated}>
  <h3>{editing ? tr('people.editPerson', 'Edit person') : tr('people.addPerson', 'Add person')}</h3>
  <label class="pp-field">
    <span>{tr('people.name', 'Name')}</span>
    <input type="text" maxlength="48" bind:value={name} placeholder={tr('people.namePlaceholder', 'e.g. Maya')} />
  </label>
  <div class="pp-field">
    <span>{tr('people.devices', 'Devices')}</span>
    <div class="pp-mac-grid">
      {#each devices as dev (dev.mac)}
        <label class="pp-check">
          <input type="checkbox" checked={macs.includes(dev.mac.toUpperCase())} onchange={() => toggleMac(dev.mac)} />
          <span>{dev.name} <small class="mono">{dev.mac}</small></span>
        </label>
      {/each}
    </div>
  </div>
  <div class="pp-acts">
    <button class="btn sm" type="button" onclick={onCancel} disabled={busy}>
      {tr('common.cancel', 'Cancel')}
    </button>
    <button class="btn sm primary" type="button" onclick={onSave} disabled={busy}>
      {tr('common.save', 'Save')}
    </button>
  </div>
</div>

<style>
  .pp-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .pp-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    cursor: pointer;
    font-size: 13px;
  }
  .pp-form {
    display: grid;
    gap: 12px;
  }
  .pp-form.pp-sep {
    margin-top: 14px;
    border-top: 1px solid var(--line);
    padding-top: 14px;
  }
  .pp-form h3 {
    margin: 0;
    font-size: 15px;
  }
  .pp-field {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }
  .pp-mac-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
    gap: 6px;
  }
  @media (pointer: coarse) {
    .pp-check {
      min-height: 44px;
    }
  }
</style>
