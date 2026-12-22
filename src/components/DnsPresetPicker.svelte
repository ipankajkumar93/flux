<script lang="ts">
  import { tr } from '../lib/i18n';
  // One look for choosing upstream DNS everywhere (LAN → DNS & local names, WAN): provider preset
  // buttons plus the server list they fill in. "ISP" means the router uses the DNS its upstream
  // hands out; picking a provider or Custom switches to the listed servers.
  import { DEFAULT_CLIENT_DNS } from '../lib/defaults';
  import Help from './Help.svelte';
  import TagInput from './TagInput.svelte';
  import { DNS_PRESETS, dnsPresetId } from '../lib/lan';

  interface Props {
    /** true: use the upstream/ISP DNS; false: use `servers`. */
    useIsp?: boolean;
    /** Space-separated server list. */
    servers?: string;
    ispLabel?: string;
    presetLabel?: string;
    presetHelp?: string;
    serversLabel?: string;
    serversHelp?: string;
    validate?: ((item: string) => boolean) | undefined;
    disabled?: boolean | undefined;
  }

  let {
    useIsp = $bindable(true),
    servers = $bindable(''),
    ispLabel = DNS_PRESETS[0]!.label, // DNS_PRESETS is a fixed non-empty table
    presetLabel = 'Upstream DNS preset',
    presetHelp = 'Choose who resolves internet domain names for your home.',
    serversLabel = 'Custom DNS forwarders',
    serversHelp = 'Disabled when using ISP / Upstream DNS. Pick Custom or a provider above to enter custom servers.',
    validate,
    disabled = false
  }: Props = $props();

  const active = $derived(dnsPresetId(useIsp, servers));

  function pick(p: (typeof DNS_PRESETS)[number]) {
    useIsp = p.id === 'isp';
    servers = p.servers.join(' ');
  }
</script>

<div class="form-row"><div class="lbl">{presetLabel}<Help text={presetHelp} /></div>
  <div class="ctl" style="flex-wrap:wrap;gap:6px" role="group" aria-label={presetLabel}>
    {#each DNS_PRESETS as p, ki (ki)}
      <button
        class="btn sm {active === p.id ? 'primary' : ''}"
        type="button"
        aria-pressed={active === p.id}
        onclick={() => pick(p)}
        {disabled}
      >{p.id === 'isp' ? ispLabel : p.label}</button>
    {/each}
    <button
      class="btn sm {active === 'custom' ? 'primary' : ''}"
      type="button"
      aria-pressed={active === 'custom'}
      onclick={() => { useIsp = false; }}
      {disabled}
    >{tr('dnsPresetPicker.custom', 'Custom')}</button>
  </div>
</div>
<div class="form-row"><div class="lbl">{serversLabel}<Help text={serversHelp} /></div>
  <div class="ctl">
    <TagInput
      bind:value={servers}
      sep=" "
      placeholder={useIsp ? tr('dnsPresetPicker.usingIspUpstreamDnsAutomatically', 'Using ISP / Upstream DNS automatically') : DEFAULT_CLIENT_DNS}
      hint={useIsp ? 'Select Custom or a DNS provider above to enter servers' : 'Press Enter, comma, or space to add multiple values'}
      {...(validate !== undefined ? { validate } : {})}
      disabled={useIsp || disabled}
    />
  </div>
</div>
