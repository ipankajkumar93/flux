<script lang="ts">
  import { tr } from '../lib/i18n';
  // One look for every "this feature needs a package" state: what is missing, what it is for,
  // and a single way to get it (the Software screen), instead of a different card per page.
  import { go } from '../lib/stores';

  interface Props {
    /** Feature name as the page calls it, e.g. "Smart Queue". */
    feature: string;
    /** Package to install, e.g. "sqm-scripts". */
    pkg: string;
    /** What happens once it is installed, e.g. "then set your speeds here." */
    then?: string;
    /** Optional technical detail (shown small, e.g. why it was not found). */
    detail?: string;
  }

  let {
    feature,
    pkg,
    then = 'then come back here to set it up.',
    detail = ''
  }: Props = $props();
</script>

<div class="panel not-installed u-max-w-720">
  <div class="panel-b">
    <p class="u-m-0-0-6"><b>{tr('notInstalled.isnTInstalledYet', '{feature} isn\'t installed yet.', { feature })}</b></p>
    <p class="hint u-m-0-0-14">{tr('common.installThe', 'Install the')} <span class="mono">{pkg}</span> {tr('notInstalled.packageFromSoftware', 'package from Software, {then}', { then })}</p>
    {#if detail}<p class="hint mono u-m-0-0-14 u-ws-pre-wrap">{detail}</p>{/if}
    <button class="btn primary" type="button" onclick={() => go('system-admin', 'software')}>{tr('common.openSoftware', 'Open Software ›')}</button>
  </div>
</div>
