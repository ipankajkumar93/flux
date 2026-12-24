<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Monitoring & storage options: persistence, connectivity probe, automated speed test schedule.
  import { PROBE_HOST } from '../../lib/defaults';
  import { t } from '../../lib/i18n';
  import type { MonitorConfig } from '../../lib/monitor';
  import { DEFAULT_CRON_TIME, speedCronToggle, type SpeedCronOn } from '../../lib/speedUptimeView';
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';

  interface Props {
    cfg: MonitorConfig;
    lastSpeedCron: SpeedCronOn;
    dirty: boolean;
    busy: boolean;
    onSave: () => void;
  }
  let { cfg = $bindable(), lastSpeedCron = $bindable(), dirty, busy, onSave }: Props = $props();

  function toggleSpeedCron(enabled: boolean) {
    const next = speedCronToggle(cfg.speedCron, enabled, lastSpeedCron);
    cfg.speedCron = next.speedCron;
    lastSpeedCron = next.last;
  }
</script>

<div class="panel" style="max-width:780px">
  <div class="panel-h">
    <h2>{tr('monitorSettings.monitoringStorageOptions', 'Monitoring & Storage Options')}</h2>
    <div style="display:flex;align-items:center;gap:10px;margin-left:auto;flex-wrap:wrap">
      <span class="hint" style="font-size:12.5px">
        {tr('monitorSettings.saveAcrossReboots', 'Save across reboots')} <Help
          text={tr('monitorSettings.offDefaultLogsStayIn', 'Off (default): logs stay in RAM (/tmp) with zero storage wear. On: mirrors the latest 50 downtime & speed entries to /etc/flux/ when states change.')}
        />
      </span>
      <span class="statechip {cfg.persistFlash ? 'st-sched' : 'st-ok'}">
        {cfg.persistFlash ? tr('monitorSettings.savedToStorage', 'Saved to storage') : tr('monitorSettings.ramOnly', 'RAM-only')}
      </span>
      <label class="toggle">
        <input aria-label={tr('monitorSettings.saveLogsAcrossReboots', 'Save logs across reboots')} type="checkbox" bind:checked={cfg.persistFlash} disabled={$session.readOnly} /><span class="track"
        ></span><span class="knob"></span>
      </label>
    </div>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('monitorSettings.activeConnectivityProbe', 'Active connectivity probe')}<Help
          text={tr('monitorSettings.pingsAnUpstreamTargetOn', 'Pings an upstream target on a cron schedule to detect ISP outages even when your Ethernet/fiber link stays physically up. Logs state changes only, and sends the internet alert when Alerts are on.')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            bind:checked={cfg.probeEnabled}
            disabled={$session.readOnly}
            aria-describedby="probe-optin"
          /><span class="track"></span><span class="knob"></span>
        </label>
        <div class="hint" id="probe-optin">
          {t('monitor.probeOptIn', { target: cfg.probeTarget, minutes: cfg.probeIntervalMin })}
        </div>
      </div>
    </div>

    {#if cfg.probeEnabled}
      <div class="form-row">
        <div class="lbl">{tr('monitorSettings.probeInterval', 'Probe interval')}</div>
        <div class="ctl">
          <select bind:value={cfg.probeIntervalMin} disabled={$session.readOnly}>
            <option value={1}>{tr('monitorSettings.every1Minute', 'Every 1 minute')}</option>
            <option value={5}>{tr('monitorSettings.every5MinutesRecommended', 'Every 5 minutes (recommended)')}</option>
            <option value={15}>{tr('monitorSettings.every15Minutes', 'Every 15 minutes')}</option>
            <option value={60}>{tr('monitorSettings.everyHour', 'Every hour')}</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          {tr('monitorSettings.probeTarget', 'Probe target')}<Help text={tr('monitorSettings.publicIpOrHostnamePinged', 'Public IP or hostname pinged by the router to verify internet reachability.')} />
        </div>
        <div class="ctl">
          <input
            type="text"
            class="mono"
            bind:value={cfg.probeTarget}
            placeholder={PROBE_HOST}
            disabled={$session.readOnly}
          />
        </div>
      </div>
    {/if}

    <div class="form-row" style={cfg.speedCron === 'off' ? 'border:0' : ''}>
      <div class="lbl">
        {tr('monitorSettings.automatedSpeedTest', 'Automated speed test')}<Help
          text={tr('monitorSettings.optionallyRunSpeedTestsAutomatically', 'Optionally run speed tests automatically on a cron schedule using your selected engine (consumes data and router CPU briefly).')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input aria-label={tr('monitorSettings.enableAutomatedSpeedTestSchedule', 'Enable automated speed test schedule')}
            type="checkbox"
            checked={cfg.speedCron !== 'off'}
            disabled={$session.readOnly}
            onchange={(e) => toggleSpeedCron(e.currentTarget.checked)}
          /><span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>

    {#if cfg.speedCron !== 'off'}
      <div class="form-row" style="border:0">
        <div class="lbl">{tr('monitorSettings.schedule', 'Schedule')}</div>
        <div class="ctl" style="flex-wrap:wrap;gap:8px">
          <select
            bind:value={cfg.speedCron}
            onchange={() => {
              if (cfg.speedCron !== 'off') lastSpeedCron = cfg.speedCron;
            }}
            disabled={$session.readOnly}
          >
            <option value="hourly">{tr('monitorSettings.hourly', 'Hourly')}</option>
            <option value="every6h">{tr('monitorSettings.every6Hours', 'Every 6 hours')}</option>
            <option value="every12h">{tr('monitorSettings.every12Hours', 'Every 12 hours')}</option>
            <option value="daily">{tr('monitorSettings.every24HoursDaily', 'Every 24 hours (daily)')}</option>
            <option value="weekly">{tr('monitorSettings.weeklySunday', 'Weekly (Sunday)')}</option>
          </select>
          {#if cfg.speedCron === 'daily' || cfg.speedCron === 'weekly'}
            <span class="hint">{tr('monitorSettings.at', 'at')}</span>
            <input
              type="time"
              value={cfg.speedCronTime || DEFAULT_CRON_TIME}
              onchange={(e) => {
                cfg.speedCronTime = e.currentTarget.value || DEFAULT_CRON_TIME;
              }}
              disabled={$session.readOnly}
              aria-label={tr('monitorSettings.scheduledSpeedTestTime', 'Scheduled speed test time')}
            />
          {/if}
        </div>
      </div>
    {/if}

    {#if !$session.readOnly}
      <div class="form-actions">
        <button class="btn primary" type="button" onclick={onSave} disabled={!dirty || busy}>
          {busy ? tr('common.saving', 'Saving…') : tr('monitorSettings.saveSettings', 'Save settings')}
        </button>
      </div>
    {/if}
  </div>
</div>
