<script lang="ts">
  // Step 1: hostname, time zone, Wi-Fi country, optional new admin password.
  import { TIMEZONES, type TzEntry } from '../../lib/system';
  import { WIZARD_PASSWORD_MAX, wizardPasswordProblem } from '../../lib/setupWizardView';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    hostname: string;
    zonename: string;
    timezone: string;
    timezones: TzEntry[];
    country: string;
    countries: { code: string; name: string }[];
    newPass: string;
    newPass2: string;
    onNext: () => void;
  }
  let {
    hostname = $bindable(),
    zonename = $bindable(),
    timezone = $bindable(),
    timezones,
    country = $bindable(),
    countries,
    newPass = $bindable(),
    newPass2 = $bindable(),
    onNext
  }: Props = $props();

  function onTz(e: Event) {
    const zn = (e.target as HTMLSelectElement).value;
    const tz = timezones.find((t) => t.zonename === zn) ?? TIMEZONES.find((t) => t.zonename === zn);
    if (tz) {
      zonename = tz.zonename;
      timezone = tz.timezone;
    }
  }
</script>

<div class="form-row">
  <div class="lbl">Hostname<small>Shown on your network and title bar (not the login username)</small></div>
  <div class="ctl"><input type="text" bind:value={hostname} /></div>
</div>
<div class="form-row">
  <div class="lbl">Time zone</div>
  <div class="ctl">
    <select value={zonename} onchange={onTz}>
      {#each timezones as t (t.zonename)}<option value={t.zonename}>{t.zonename}</option>{/each}
    </select>
  </div>
</div>
<div class="form-row">
  <div class="lbl">Country / region<small>Sets legal Wi-Fi channels and transmit power limits</small></div>
  <div class="ctl">
    <select bind:value={country}>
      <option value="">Driver default</option>
      {#each countries as c, i (i)}<option value={c.code}>{c.code} — {c.name}</option>{/each}
    </select>
  </div>
</div>
<div class="form-row">
  <div class="lbl">New admin password<small>Leave blank to keep current password</small></div>
  <div class="ctl">
    <PasswordInput
      bind:value={newPass}
      policy={true}
      maxLen={WIZARD_PASSWORD_MAX}
      placeholder="Minimum 12 characters"
      style="width:min(300px,100%);min-width:0"
    />
  </div>
</div>
<div class="form-row">
  <div class="lbl">Confirm password</div>
  <div class="ctl"><PasswordInput bind:value={newPass2} style="width:min(300px,100%);min-width:0" /></div>
</div>
<div class="form-actions">
  <button class="btn primary" onclick={onNext} disabled={Boolean(wizardPasswordProblem(newPass, newPass2))}>
    Next: Internet ›
  </button>
</div>
