<script lang="ts">
  // Alerts tab (System & Admin): ntfy + Telegram notifications (U-TD6a). Own tab at the user's request
  // (2026-12-22). This screen loads once; each card saves only its own part and hands back the result.
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta, session } from '../lib/stores';
  import { errorText } from '../lib/errors';
  import { loadAlerts, wanAlertNeedsProbe, type AlertChannels, type AlertSettings } from '../lib/alerts';
  import { meshMembership } from '../lib/meshMembership';
  import AlertEventsCard from '../components/alerts/AlertEventsCard.svelte';
  import AlertNtfyCard from '../components/alerts/AlertNtfyCard.svelte';
  import AlertTelegramCard from '../components/alerts/AlertTelegramCard.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  let loading = $state(true);
  let error = $state('');
  let settings = $state<AlertSettings | null>(null);
  let channels = $state<AlertChannels | null>(null);
  let probeEnabled = $state(false);
  /** "Send alerts" as shown in the events card. Off: the channel switches are locked as they are. */
  let sending = $state(false);
  /** Bumped after a load or save so the events card restarts from the saved values. */
  let rev = $state(0);

  async function load() {
    loading = true;
    error = '';
    try {
      const r = await loadAlerts();
      settings = r.settings;
      channels = r.channels;
      probeEnabled = r.probeEnabled;
      rev++;
    } catch (e) {
      error = errorText(e, tr('alerts.loadFailed', 'Could not read the alert settings.'));
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    if (!$session.readOnly) void load();
    else loading = false;
  });
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr(
        'alerts.pageIntro',
        'Get a message on your phone when the internet goes down or comes back, a new device joins, or an access point goes offline.'
      )}
    </p>
  </div>
  {#if !$session.readOnly}
    <button class="btn sm" type="button" onclick={load} disabled={loading}>
      <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
        'common.refresh',
        'Refresh'
      )}
    </button>
  {/if}
</div>

<!-- Locked while reading: the answer restarts the events card, which would drop a change made meanwhile. -->
<div class="alp-stack" inert={loading}>
  {#if $session.readOnly}
    <div class="panel narrow">
      <div class="panel-b">
        <p class="hint alp-msg">
          {tr('alerts.readOnly', 'Alert settings can only be viewed and changed by an administrator.')}
        </p>
      </div>
    </div>
  {:else if loading && !settings}
    <div class="panel narrow"><div class="panel-b"><div class="skel alp-skel"></div></div></div>
  {:else if error || !settings || !channels}
    <div class="panel narrow">
      <div class="panel-b">
        <p class="hint alp-msg" role="alert">
          {error}
          <button class="link-btn" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
        </p>
      </div>
    </div>
  {:else}
    {#key rev}
      <AlertEventsCard
        {settings}
        {channels}
        wanNeedsProbe={wanAlertNeedsProbe($meshMembership, probeEnabled)}
        onSending={(on) => (sending = on)}
        onSaved={(s, ch) => {
          settings = s;
          channels = ch;
          rev++;
        }}
      />
    {/key}
    <AlertNtfyCard {sending} {settings} {channels} onSaved={(ch) => (channels = ch)} />
    <AlertTelegramCard {sending} {settings} {channels} onSaved={(ch) => (channels = ch)} />
  {/if}

  <LuciMap
    maxWidth="740px"
    rows={[
      {
        what: tr('alerts.luciWhat', 'Alert events and quiet hours'),
        luci: tr('alerts.luciWhere', 'Not in LuCI (Flux only)'),
        config: '/etc/config/flux (alerts) · /etc/flux/alerts.secret'
      }
    ]}
  />
</div>

<style>
  .alp-stack {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .alp-skel {
    height: 180px;
  }
  .alp-msg {
    margin: 0;
  }
</style>
