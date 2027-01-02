<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → DNS & Local Names: dnsmasq resolver options, local hostnames and CNAME aliases.
  import Help from '../Help.svelte';
  import DnsPresetPicker from '../DnsPresetPicker.svelte';
  import { EXAMPLE } from '../../lib/defaults';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import TagInput from '../TagInput.svelte';
  import { isDnsmasqServer, isHostnameOrIp, isIpv4, isRebindDomain } from '../../lib/validate';
  import type { DnsDrafts } from '../../lib/lanView';
  import {
    addLocalCname,
    cnameProblem,
    addLocalDomain,
    deleteDhcpSection,
    type DnsCfg,
    type LocalCname,
    type LocalDomain
  } from '../../lib/lan';
  import Icon from '../Icon.svelte';

  interface Props {
    dns: DnsCfg | null;
    dnsUseIsp: boolean;
    dnsServersTxt: string;
    domains: LocalDomain[];
    cnames: LocalCname[];
    busy: boolean;
    /** Kept by the page so typed entries survive switching tabs. */
    drafts: DnsDrafts;
    onSaveDns: () => void;
    /** Re-read the page after a hostname or alias change. */
    onChanged: () => Promise<void>;
  }

  let {
    dns = $bindable(),
    dnsUseIsp = $bindable(),
    dnsServersTxt = $bindable(),
    domains,
    cnames,
    busy = $bindable(),
    drafts = $bindable(),
    onSaveDns,
    onChanged
  }: Props = $props();

  async function addDomain() {
    if (!isHostnameOrIp(drafts.domName) || !isIpv4(drafts.domIp)) {
      toast(tr('lanDnsTab.enterAValidHostnameAnd', 'Enter a valid hostname and IPv4 address'), 'error');
      return;
    }
    busy = true;
    try {
      await addLocalDomain(drafts.domName, drafts.domIp);
      drafts.domName = '';
      drafts.domIp = '';
      toast(tr('lanDnsTab.localHostnameAdded', 'Local hostname added'));
      await onChanged();
    } catch {
      toast(tr('lanDnsTab.couldNotAddHostname', 'Could not add hostname'), 'error');
    } finally {
      busy = false;
    }
  }

  async function addCname() {
    const bad = cnameProblem(drafts.cnAlias, drafts.cnTarget, cnames);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    busy = true;
    try {
      await addLocalCname(drafts.cnAlias, drafts.cnTarget);
      drafts.cnAlias = '';
      drafts.cnTarget = '';
      toast(tr('lanDnsTab.cnameAliasAdded', 'CNAME alias added'));
      await onChanged();
    } catch (e) {
      toast((e instanceof Error && e.message) || tr('lanDnsTab.couldNotAddCname', 'Could not add CNAME'), 'error');
    } finally {
      busy = false;
    }
  }

  async function delDhcp(id: string) {
    busy = true;
    try {
      await deleteDhcpSection(id);
      toast(tr('lanDnsTab.entryRemoved', 'Entry removed'), 'info');
      await onChanged();
    } catch {
      toast(tr('lanDnsTab.couldNotRemoveEntry', 'Could not remove entry'), 'error');
    } finally {
      busy = false;
    }
  }

  const onEnter = (fn: () => Promise<void>) => (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void fn();
    }
  };
</script>

{#snippet toggleRow(label: string, help: string, key: 'boguspriv' | 'authoritative' | 'logqueries', last = false)}
  {#if dns}
    <div class="form-row" style={last ? 'border:0' : undefined}>
      <div class="lbl">{label}<Help text={help} /></div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={dns[key]} disabled={$session.readOnly} /><span class="track"></span><span
            class="knob"
          ></span>
        </label>
      </div>
    </div>
  {/if}
{/snippet}

{#if dns}
  <div class="panel u-max-w-760 u-mb-16">
    <div class="panel-h"><h2>{tr('lanDnsTab.dnsResolverDnsmasq', 'DNS Resolver (dnsmasq)')}</h2></div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">{tr('lanDnsTab.localDomainSuffix', 'Local domain suffix')}<Help text={tr('lanDnsTab.allowsReachingLocalDevicesBy', 'Allows reaching local devices by name, e.g. nas.lan.')} /></div>
        <div class="ctl"><input type="text" bind:value={dns.domain} disabled={$session.readOnly} /></div>
      </div>
      <DnsPresetPicker
        bind:useIsp={dnsUseIsp}
        bind:servers={dnsServersTxt}
        presetHelp={tr('lanDnsTab.presetHelp', 'Choose who resolves internet domain names for your home. Servers set here override Connection & VLAN.')}
        validate={isDnsmasqServer}
        disabled={$session.readOnly}
      />
      <div class="form-row">
        <div class="lbl">
          {tr('lanDnsTab.dnsRebindProtection', 'DNS rebind protection')}<Help
            text={tr('lanDnsTab.blocksUpstreamDnsRepliesPointing', 'Blocks upstream DNS replies pointing to private LAN IPs (protects against DNS rebinding attacks).')}
          />
        </div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={dns.rebindProtection} disabled={$session.readOnly} /><span
              class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          {tr('lanDnsTab.allowedDomains', 'Allowed domains')}<Help
            text={tr('lanDnsTab.allowedDomainsHelp', 'The protection blocks a public name that leads to a device in your home, such as your own server. Names of the domains listed here, and everything below them, are let through.')}
          />
        </div>
        <div class="ctl">
          <TagInput
            bind:value={
              () => dns?.rebindDomains.join(' ') ?? '',
              (v) => {
                if (dns) dns.rebindDomains = v.split(/\s+/).filter(Boolean);
              }
            }
            placeholder={EXAMPLE.domain}
            hint={dns.rebindProtection
              ? tr('lanDnsTab.allowedDomainsHint', 'Only domains you trust. Press Enter after each one.')
              : tr('lanDnsTab.allowedDomainsOff', 'Not needed while the protection is off.')}
            validate={isRebindDomain}
            disabled={$session.readOnly || !dns.rebindProtection}
          />
        </div>
      </div>
      <details class="adv u-mt-8">
        <summary>{tr('lanDnsTab.advancedDnsDhcpDaemonOptions', 'Advanced DNS & DHCP daemon options')}</summary>
        <div class="advb">
          {@render toggleRow(
            'Filter private reverse lookups',
            'Prevents forwarding reverse DNS lookups for private LAN IPs to upstream ISP servers (boguspriv).',
            'boguspriv'
          )}
          {@render toggleRow(
            'Authoritative DHCP server',
            'Speeds up client IP re-acquisition after router reboot when this is the only DHCP server on your LAN.',
            'authoritative'
          )}
          {@render toggleRow(
            'Log DNS queries',
            'Writes resolved DNS queries to System Log for troubleshooting (may increase log volume).',
            'logqueries',
            true
          )}
        </div>
      </details>
      {#if !$session.readOnly}<div class="form-actions">
          <button class="btn primary" onclick={onSaveDns} disabled={busy}>{tr('lanDnsTab.saveDns', 'Save DNS')}</button>
        </div>{/if}
    </div>
  </div>
{/if}

<div class="panel u-max-w-760 u-mb-16">
  <div class="panel-h">
    <h2>{tr('lanDnsTab.localHostnames', 'Local Hostnames')}</h2>
    <span class="statechip {domains.length ? 'st-ok' : 'st-sched'}">{tr('lanDnsTab.configured', '{count} configured', { count: domains.length })}</span>
  </div>
  <div class="panel-b">
    {#each domains as d (d.id)}
      <div class="devrow2">
        <div><b class="mono">{d.name}</b><small class="mono">{d.ip}</small></div>
        {#if !$session.readOnly}<button
            class="btn sm ghost"
            onclick={() => delDhcp(d.id)}
            aria-label={`Remove ${d.name}`}
          >
            <Icon name="i-trash" size={14} />
            {tr('common.remove', 'Remove')}
          </button>{/if}
      </div>
    {/each}
    {#if !domains.length}<p class="hint u-m-0-0-8">{tr('lanDnsTab.noCustomLocalHostnamesAdded', 'No custom local hostnames added yet.')}</p>{/if}
    {#if !$session.readOnly}
      <div class="u-flex u-gap-8 u-flex-wrap u-mt-12">
        <input
          type="text"
          bind:value={drafts.domName}
          aria-label={tr('common.hostname', 'Hostname')}
          placeholder="nas.lan"
          class="u-flex-1 u-min-w-150"
          onkeydown={onEnter(addDomain)}
        />
        <input
          type="text"
          class="mono u-flex-1 u-min-w-140"
          bind:value={drafts.domIp}
          aria-label={tr('common.ipAddress', 'IP address')}
          placeholder={EXAMPLE.hostIp}
          onkeydown={onEnter(addDomain)}
        />
        <button class="btn primary" onclick={addDomain} disabled={busy}>{tr('lanDnsTab.addHostname', 'Add hostname')}</button>
      </div>
    {/if}
  </div>
</div>

<div class="panel u-max-w-760">
  <div class="panel-h">
    <h2>{tr('lanDnsTab.cnameAliases', 'CNAME Aliases')}</h2>
    <span class="statechip {cnames.length ? 'st-ok' : 'st-sched'}">{tr('lanDnsTab.configured', '{count} configured', { count: cnames.length })}</span>
  </div>
  <div class="panel-b">
    {#each cnames as c (c.id)}
      <div class="devrow2">
        <div><b class="mono">{c.cname}</b><small class="mono">→ {c.target}</small></div>
        {#if !$session.readOnly}<button
            class="btn sm ghost"
            onclick={() => delDhcp(c.id)}
            aria-label={`Remove ${c.cname}`}
          >
            <Icon name="i-trash" size={14} />
            {tr('common.remove', 'Remove')}
          </button>{/if}
      </div>
    {/each}
    {#if !cnames.length}<p class="hint u-m-0-0-8">{tr('lanDnsTab.noCnameAliasesConfiguredYet', 'No CNAME aliases configured yet.')}</p>{/if}
    {#if !$session.readOnly}
      <div class="u-flex u-gap-8 u-flex-wrap u-mt-12">
        <input
          type="text"
          bind:value={drafts.cnAlias}
          aria-label={tr('lanDnsTab.aliasName', 'Alias name')}
          placeholder="plex.lan"
          class="u-flex-1 u-min-w-150"
          onkeydown={onEnter(addCname)}
        />
        <input
          type="text"
          bind:value={drafts.cnTarget}
          aria-label={tr('lanDnsTab.aliasTarget', 'Points to hostname')}
          placeholder="nas.lan"
          class="u-flex-1 u-min-w-150"
          onkeydown={onEnter(addCname)}
        />
        <button class="btn primary" onclick={addCname} disabled={busy}>{tr('lanDnsTab.addAlias', 'Add alias')}</button>
      </div>
    {/if}
  </div>
</div>
