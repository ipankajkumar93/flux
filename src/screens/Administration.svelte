<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { noteSelfName } from '../lib/nodeNames';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import AdminGeneral from '../components/admin/AdminGeneral.svelte';
  import AdminAccess from '../components/admin/AdminAccess.svelte';
  import AdminSecurity from '../components/admin/AdminSecurity.svelte';
  import AdminLedsSchedule from '../components/admin/AdminLedsSchedule.svelte';
  import {
    loadSystem,
    saveSystem,
    setPassword,
    reboot,
    loadTimezones,
    getLocalTime,
    syncTimeWithBrowser,
    loadNtp,
    saveNtp,
    loadSsh,
    saveSsh,
    loadHttpsRedirect,
    loadLeds,
    loadLedNetDevices,
    setAllLeds,
    saveLed,
    TIMEZONES,
    normalizeTimezoneChoice,
    loadRebootSchedule,
    saveRebootSchedule,
    loadDefaultPage,
    setDefaultPage,
    type SysCfg,
    type TzEntry,
    type SshCfg,
    type LedCfg,
    type LedNetDeviceOption,
    type RebootSchedule
  } from '../lib/system';
  import {
    ADMIN_LUCI_ROWS,
    adminPasswordProblem,
    hostnameChangeProblem,
    ntpServerList,
    sshPortProblem
  } from '../lib/adminView';
  import { httpsRedirectRun } from '../lib/adminRun';
  import { failText, toast } from '../lib/toast';
  import { session, bumpDeviceConfig } from '../lib/stores';
  import { call } from '../lib/ubus';
  import { FileStat, callChecked } from '../lib/schemas';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let cfg = $state<SysCfg | null>(null);
  let orig = $state('');
  let timezones = $state<TzEntry[]>(TIMEZONES);
  let routerTime = $state<number | null>(null);
  let ntpEnabled = $state(true);
  let ntpServers = $state('');
  let ssh = $state<SshCfg | null>(null);
  let httpsRedirect = $state(false);
  let leds = $state<LedCfg[]>([]);
  let netDevices = $state<LedNetDeviceOption[]>([]);

  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let pw1 = $state('');
  let pw2 = $state('');
  let confirmReboot = $state(false);

  let sched = $state<RebootSchedule>({ enabled: false, hour: 4, minute: 0, day: '*' });
  let schedBusy = $state(false);

  let ntpOrig = $state('');
  let sshOrig = $state('');
  let schedOrig = $state('');

  let home = $state(false);
  let homeBusy = $state(false);
  let hasLuci = $state(false);
  async function checkLuciInstalled() {
    try {
      const r = await callChecked(FileStat, 'file', 'stat', { path: '/www/cgi-bin/luci' }, { retries: 0 });
      if (r.type || r.size != null || r.inode != null) {
        hasLuci = true;
        return;
      }
    } catch {
      /* fall back below */
    }
    if (typeof fetch !== 'undefined') {
      fetch('/cgi-bin/luci', { method: 'HEAD' })
        .then((res) => {
          if (res.ok || res.status === 403) hasLuci = true;
        })
        .catch(() => {});
    }
  }

  async function load() {
    loading = true;
    try {
      const [sys, tzs, lt, ntp, sc, hm, sh, hr, ld, devs] = await Promise.all([
        loadSystem(),
        loadTimezones(),
        getLocalTime(),
        loadNtp().catch(() => ({ enabled: true, servers: [] as string[] })),
        loadRebootSchedule().catch(() => $state.snapshot(sched)),
        loadDefaultPage().catch(() => false),
        loadSsh(),
        loadHttpsRedirect().catch(() => false),
        loadLeds().catch(() => [] as LedCfg[]),
        loadLedNetDevices().catch(() => [] as LedNetDeviceOption[])
      ]);
      const normTz = normalizeTimezoneChoice(tzs, sys);
      sys.zonename = normTz.zonename;
      sys.timezone = normTz.timezone;
      cfg = sys;
      orig = JSON.stringify(sys);
      timezones = normTz.list;
      routerTime = lt;
      ntpEnabled = ntp.enabled;
      ntpServers = ntp.servers.join(' ');
      ntpOrig = JSON.stringify({ enabled: ntpEnabled, servers: ntpServers });
      sched = sc;
      schedOrig = JSON.stringify(sc);
      home = hm;
      ssh = sh;
      sshOrig = sh ? JSON.stringify(sh) : '';
      httpsRedirect = hr;
      leds = ld;
      netDevices = devs;
      error = '';
    } catch {
      error = tr('administration.couldNotReadTheSystem', 'Could not read the system configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
    void checkLuciInstalled();
  });

  const dirty = $derived(cfg ? JSON.stringify(cfg) !== orig : false);
  const ntpNow = () => JSON.stringify({ enabled: ntpEnabled, servers: ntpServers });

  async function applySystem(): Promise<boolean> {
    if (!cfg) return false;
    const badHost = hostnameChangeProblem(cfg, orig); // unchanged LuCI name is fine
    if (badHost) {
      toast(badHost, 'error');
      return false;
    }
    busy = true;
    try {
      await saveSystem($state.snapshot(cfg));
      noteSelfName(cfg.hostname); // every screen shows the new name now
      orig = JSON.stringify(cfg);
      await call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
      bumpDeviceConfig();
      toast(tr('administration.systemSettingsApplied', 'System settings applied'));
      return true;
    } catch (e) {
      toast(failText('Could not apply changes', e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  async function syncTime() {
    busy = true;
    try {
      await syncTimeWithBrowser();
      routerTime = await getLocalTime();
      toast(tr('administration.routerClockSynced', 'Router clock synced'));
    } catch (e) {
      toast(failText('Could not sync router time', e), 'error');
    } finally {
      busy = false;
    }
  }
  async function applyNtp(): Promise<boolean> {
    const { servers, problem } = ntpServerList(ntpServers);
    if (problem) {
      toast(problem, 'error');
      return false;
    }
    busy = true;
    try {
      await saveNtp(ntpEnabled, servers);
      ntpOrig = ntpNow();
      toast(tr('administration.ntpTimeServersUpdated', 'NTP time servers updated'));
      return true;
    } catch (e) {
      toast(failText('Could not update NTP settings', e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  async function toggleHome(e: Event) {
    const el = e.target as HTMLInputElement;
    homeBusy = true;
    try {
      await setDefaultPage(el.checked);
      home = el.checked;
      toast(home ? 'Flux is now the default page' : 'Default page restored');
    } catch (err) {
      el.checked = home;
      toast(failText('Could not change default page', err), 'error');
    } finally {
      homeBusy = false;
    }
  }
  async function toggleHttps(e: Event) {
    const el = e.target as HTMLInputElement;
    busy = true;
    const want = el.checked;
    const prev = httpsRedirect;
    try {
      const ok = await httpsRedirectRun(want, typeof location !== 'undefined' ? location.protocol : '', () => {
        httpsRedirect = prev;
        el.checked = prev;
      });
      if (ok) httpsRedirect = want;
      else el.checked = httpsRedirect;
    } finally {
      busy = false;
    }
  }
  async function changePassword(): Promise<boolean> {
    const bad = adminPasswordProblem(pw1, pw2);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    busy = true;
    try {
      await setPassword(pw1);
      pw1 = pw2 = '';
      toast(tr('administration.routerPasswordChanged', 'Router password changed'));
      return true;
    } catch (e) {
      toast(failText('Could not change password', e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  async function applySsh(): Promise<boolean> {
    if (!ssh) return false;
    const bad = sshPortProblem(ssh.port);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    busy = true;
    try {
      await saveSsh($state.snapshot(ssh));
      sshOrig = JSON.stringify(ssh);
      toast(tr('administration.sshSettingsSaved', 'SSH settings saved'));
      return true;
    } catch (e) {
      toast(failText('Could not save SSH settings', e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  async function toggleLeds(on: boolean) {
    busy = true;
    try {
      await setAllLeds(on);
      toast(on ? 'Status LEDs turned on' : 'Status LEDs turned off (Night mode)');
      leds = await loadLeds().catch(() => leds);
    } catch (e) {
      toast(failText('Could not update LEDs', e), 'error');
    } finally {
      busy = false;
    }
  }
  async function saveSingleLed(led: LedCfg) {
    busy = true;
    try {
      await saveLed($state.snapshot(led));
      toast(tr('administration.ledUpdated', 'LED "{name}" updated', { name: led.name }));
      leds = await loadLeds().catch(() => leds);
    } catch (e) {
      toast(failText(`Could not save LED "${led.name}"`, e), 'error');
    } finally {
      busy = false;
    }
  }
  async function applySchedule(): Promise<boolean> {
    schedBusy = true;
    try {
      await saveRebootSchedule($state.snapshot(sched));
      schedOrig = JSON.stringify(sched);
      toast(sched.enabled ? 'Scheduled reboot saved' : 'Scheduled reboot turned off');
      return true;
    } catch (e) {
      toast(failText('Could not save schedule', e), 'error');
      return false;
    } finally {
      schedBusy = false;
    }
  }
  const ntpDirty = () => Boolean(ntpOrig && ntpNow() !== ntpOrig);
  const sshDirty = () => Boolean(ssh && sshOrig && JSON.stringify(ssh) !== sshOrig);
  const schedDirty = () => Boolean(schedOrig && JSON.stringify(sched) !== schedOrig);
  onDestroy(
    registerUnsavedGuard({
      label: 'Administration settings',
      isDirty: () => {
        if ($session.readOnly) return false;
        return dirty || ntpDirty() || sshDirty() || schedDirty() || Boolean(pw1 || pw2);
      },
      save: async () => {
        if (dirty && !(await applySystem())) return false;
        if (ntpDirty() && !(await applyNtp())) return false;
        if ((pw1 || pw2) && !(await changePassword())) return false;
        if (sshDirty() && !(await applySsh())) return false;
        if (schedDirty() && !(await applySchedule())) return false;
        return true;
      },
      discard: () => {
        if (orig) cfg = JSON.parse(orig);
        if (ntpOrig) {
          const s = JSON.parse(ntpOrig);
          ntpEnabled = s.enabled;
          ntpServers = s.servers;
        }
        if (sshOrig) ssh = JSON.parse(sshOrig);
        if (schedOrig) sched = JSON.parse(schedOrig);
        pw1 = pw2 = '';
      }
    })
  );
  async function doReboot() {
    confirmReboot = false;
    busy = true;
    try {
      await reboot();
    } catch (e) {
      toast(failText('Could not reboot router', e), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('administration.hostnameClockNtpPasswordSsh', 'Hostname, clock & NTP, password, SSH keys, HTTPS access, LEDs, and power.')}</p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:100px"></div>
      <div class="skel" style="height:100px"></div>
    </div>
  </div>
{:else if error || !cfg}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <AdminGeneral
    bind:cfg
    {timezones}
    {routerTime}
    {dirty}
    {busy}
    onSyncTime={syncTime}
    onApply={() => void applySystem()}
  />

  <AdminAccess
    bind:ntpEnabled
    bind:ntpServers
    {home}
    {homeBusy}
    {httpsRedirect}
    {hasLuci}
    {busy}
    onSaveNtp={() => void applyNtp()}
    onToggleHome={toggleHome}
    onToggleHttps={toggleHttps}
  />

  <AdminSecurity
    bind:pw1
    bind:pw2
    bind:ssh
    {busy}
    onChangePassword={() => void changePassword()}
    onSaveSsh={() => void applySsh()}
  />

  <AdminLedsSchedule
    bind:leds
    {netDevices}
    bind:sched
    {busy}
    {schedBusy}
    onToggleLeds={toggleLeds}
    onSaveLed={saveSingleLed}
    onSaveSchedule={() => void applySchedule()}
  />

  {#if !$session.readOnly}
    <div class="panel" style="max-width:740px">
      <div class="panel-h"><h2>{tr('administration.power', 'Power')}</h2></div>
      <div class="panel-b" style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center">
        <p class="hint" style="margin:0">
          {tr('administration.restartTheRouterManuallyWi', 'Restart the router manually. Wi-Fi and internet connections will drop briefly.')}
        </p>
        <button class="btn danger" onclick={() => (confirmReboot = true)} disabled={busy}>{tr('administration.rebootRouter', 'Reboot router')}</button>
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={ADMIN_LUCI_ROWS} />
{/if}

<Modal
  open={confirmReboot}
  title={tr('administration.rebootRouterNow', 'Reboot router now?')}
  message={tr('administration.yourInternetAndWiFi', 'Your internet and Wi-Fi will drop for about a minute. This page will automatically reconnect when the router comes back.')}
  confirmLabel={tr('administration.rebootNow', 'Reboot now')}
  danger={true}
  {busy}
  onCancel={() => (confirmReboot = false)}
  onConfirm={doReboot}
/>
