<script lang="ts">
  // Optional packages a plain sysupgrade drops: list them for owut / Firmware Selector (U-TD7c).
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { listPackages } from '../../lib/software';
  import Loading from '../Loading.svelte';

  const TRACKED_PKG_PREFIXES = [
    'flux',
    'usteer',
    'umdns',
    'sqm-scripts',
    'ddns-scripts',
    'miniupnpd',
    'mwan3',
    'ksmbd',
    'samba4',
    'minidlna',
    'adblock',
    'banip',
    'vnstat',
    'nlbwmon',
    'wireguard-tools',
    'tailscale',
    'etherwake'
  ];

  let pkgs = $state<string[]>([]);
  let phase = $state<'idle' | 'loading' | 'done' | 'error'>('idle');
  let err = $state('');

  async function load() {
    if (phase === 'loading' || phase === 'done') return;
    phase = 'loading';
    try {
      const res = await listPackages();
      pkgs = res.packages.filter((p) => TRACKED_PKG_PREFIXES.some((pre) => p.name.startsWith(pre))).map((p) => p.name);
      phase = 'done';
    } catch (e) {
      err = errorText(e, tr('firmware.pkgsFailed', 'Could not read the installed packages.'));
      phase = 'error';
    }
  }
</script>

<details
  class="adv sp-adv"
  ontoggle={(e) => {
    if ((e.currentTarget as HTMLDetailsElement).open) void load();
  }}
>
  <summary>{tr('firmware.owutGuide', 'Packages to include in owut / Firmware Selector')}</summary>
  <div class="advb">
    <p class="hint sp-hint">
      {tr(
        'firmware.owutHint',
        'Standard sysupgrade replaces custom packages unless kept by owut or Firmware Selector; Flux heals them from your signed feed after reboot.'
      )}
    </p>
    {#if phase === 'loading'}
      <Loading at="snapshot-packages" line />
    {:else if phase === 'error'}
      <p class="sp-err" role="alert">{err}</p>
    {:else if pkgs.length > 0}
      <div class="mono sp-list">{pkgs.join(' ')}</div>
    {:else}
      <p class="hint sp-none">{tr('firmware.noExtraPkgs', 'No extra tracked packages detected.')}</p>
    {/if}
  </div>
</details>

<style>
  .sp-adv {
    margin-top: 8px;
  }
  .sp-hint {
    margin: 0 0 8px;
  }
  .sp-none,
  .sp-err {
    margin: 0;
  }
  .sp-err {
    color: var(--crit-text);
  }
  .sp-list {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
</style>
