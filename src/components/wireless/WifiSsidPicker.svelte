<script lang="ts">
  // SSID multi-select for the Wi-Fi schedule editor; stays in step with "Schedule all SSIDs".
  import { toggleSsid } from '../../lib/wifiSchedule';

  interface Props {
    ssids: string[];
    selected: string[];
    pickerLabel: string;
    /** id of the visible label of this control. */
    labelledby: string;
  }
  let { ssids, selected = $bindable(), pickerLabel, labelledby }: Props = $props();
  const uid = $props.id();
</script>

<details class="ws-multi">
  <summary aria-labelledby="{labelledby} {uid}-sum"><span id="{uid}-sum">{pickerLabel}</span></summary>
  <div class="ws-multi-list" role="group" aria-labelledby={labelledby}>
    {#each ssids as name (name)}
      <label class="ws-multi-opt">
        <input
          type="checkbox"
          checked={selected.includes(name)}
          onchange={() => (selected = toggleSsid(selected, name, ssids))}
        />
        <span>{name}</span>
      </label>
    {/each}
  </div>
</details>

<style>
  .ws-multi {
    position: relative;
    min-width: min(260px, 100%);
  }
  .ws-multi summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 36px;
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel);
    color: var(--ink);
    cursor: pointer;
    list-style: none;
  }
  .ws-multi summary::-webkit-details-marker {
    display: none;
  }
  .ws-multi summary::after {
    content: '▾';
    color: var(--muted);
  }
  .ws-multi[open] summary::after {
    content: '▴';
  }
  .ws-multi-list {
    display: grid;
    gap: 2px;
    margin-top: 6px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel);
    max-height: 240px;
    overflow: auto;
  }
  .ws-multi-opt {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 4px 8px;
    border-radius: 8px;
    cursor: pointer;
  }
  .ws-multi-opt:hover {
    background: var(--hover-bg);
  }
  @media (pointer: coarse) {
    .ws-multi summary,
    .ws-multi-opt {
      min-height: 44px;
    }
  }
</style>
