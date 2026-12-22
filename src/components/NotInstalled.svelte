<script lang="ts">
  import { tr } from '../lib/i18n';
  // One look for every "this feature needs a package" state: what is missing, what it is for,
  // and a single way to get it (the Software screen), instead of a different card per page.
  import { go } from '../lib/stores';

  /** Feature name as the page calls it, e.g. "Smart Queue". */
  export let feature: string;
  /** Package to install, e.g. "sqm-scripts". */
  export let pkg: string;
  /** What happens once it is installed, e.g. "then set your speeds here." */
  export let then = 'then come back here to set it up.';
  /** Optional technical detail (shown small, e.g. why it was not found). */
  export let detail = '';
</script>

<div class="panel not-installed" style="max-width:720px">
  <div class="panel-b">
    <p style="margin:0 0 6px"><b>{tr('notInstalled.isnTInstalledYet', '{feature} isn\'t installed yet.', { feature })}</b></p>
    <p class="hint" style="margin:0 0 14px">{tr('common.installThe', 'Install the')} <span class="mono">{pkg}</span> {tr('notInstalled.packageFromSoftware', 'package from Software, {then}', { then })}</p>
    {#if detail}<p class="hint mono" style="margin:0 0 14px;white-space:pre-wrap">{detail}</p>{/if}
    <button class="btn primary" type="button" on:click={() => go('hub-system', 'software')}>{tr('common.openSoftware', 'Open Software ›')}</button>
  </div>
</div>
