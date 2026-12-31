<script lang="ts">
  // Day and time of the scheduled reboot: the same two fields under Administration and under Scheduled Tasks.
  import { tr } from '../lib/i18n';
  import { DOW, parseSchedTime, schedTimeText } from '../lib/adminView';
  import { rebootTimeProblem, type RebootSchedule } from '../lib/system';
  import TimePick from './TimePick.svelte';

  interface Props {
    sched: RebootSchedule;
    disabled?: boolean | undefined;
  }
  let { sched = $bindable(), disabled = false }: Props = $props();

  const bad = $derived(rebootTimeProblem(sched));
  function setTime(value: string) {
    const t = parseSchedTime(value);
    sched.hour = t.hour;
    sched.minute = t.minute;
  }
</script>

<select bind:value={sched.day} {disabled} aria-label={tr('rebootWhen.day', 'Day of the reboot')}>
  {#each DOW as d (d.v)}<option value={d.v}>{d.label}</option>{/each}
</select>
<span class="hint">{tr('adminLedsSchedule.at', 'at')}</span>
<TimePick
  bind:value={() => schedTimeText(sched), setTime}
  label={tr('rebootWhen.time', 'Time of the reboot')}
  {disabled}
/>
{#if bad}<p class="hint u-m-0 u-c-crit-text" role="alert">{bad}</p>{/if}
