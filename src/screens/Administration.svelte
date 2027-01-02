<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { noteSelfName } from '../lib/nodeNames';
  import { onDestroy } from 'svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import AdminGeneral from '../components/admin/AdminGeneral.svelte';
  import AdminAccess from '../components/admin/AdminAccess.svelte';
  import AdminSecurity from '../components/admin/AdminSecurity.svelte';
  import AdminLedsSchedule from '../components/admin/AdminLedsSchedule.svelte';
  import AdminPower from '../components/admin/AdminPower.svelte';
  import {
    loadSystem,
    luciInstalled,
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

  let sched = $state<RebootSchedule>({ enabled: false, hour: 4, minute: 0, day: '*' });
  let schedBusy = $state(false);

  let ntpOrig = $state('');
  let sshOrig = $state('');
  let schedOrig = $state('');

  let home = $state(false);
  let homeBusy = $state(false);
  let hasLuci = $state(false);
  let peerNames = $state<string[]>([]);
  async function load() {
    loading = true;
    try {
      const [sys, tzs, lt, ntp, sc, hm, sh, hr, ld, devs, nodesRes] = await Promise.all([
        loadSystem(),
        loadTimezones(),
        getLocalTime(),
        loadNtp().catch(() => ({ enabled: true, servers: [] as string[] })),
        loadRebootSchedule().catch(() => $state.snapshot(sched)),
        loadDefaultPage().catch(() => false),
        loadSsh(),
        loadHttpsRedirect().catch(() => false),
        loadLeds().catch(() => [] as LedCfg[]),
        loadLedNetDevices().catch(() => [] as LedNetDeviceOption[]),
        call<{ nodes?: Array<{ name?: string; self?: boolean }> }>('flux.mesh', 'nodes', { refresh: false }, { retries: 0 }).catch(() => null)
      ]);
      peerNames = (nodesRes?.nodes ?? [])
        .filter((n) => !n.self && typeof n.name === 'string' && n.name.trim())
        .map((n) => n.name!.trim());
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
    void luciInstalled().then((yes) => (hasLuci = yes));
  });

  const dirty = $derived(cfg ? JSON.stringify(cfg) !== orig : false);
  const ntpNow = () => JSON.stringify({ enabled: ntpEnabled, servers: ntpServers });

  /** One save: buttons off while it runs, then the result as a message. */
  async function run(work: () => Promise<unknown>, ok: string, fail: string): Promise<boolean> {
    busy = true;
    try {
      await work();
      if (ok) toast(ok);
      return true;
    } catch (e) {
      toast(failText(fail, e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  /** Shows why a form cannot be saved; true when it cannot. */
  function refused(problem: string | null | undefined): boolean {
    if (problem) toast(problem, 'error');
    return Boolean(problem);
  }

  async function applySystem(): Promise<boolean> {
    const c = cfg;
    if (!c || refused(hostnameChangeProblem(c, orig, peerNames))) return false; // unchanged LuCI name is fine
    return run(
      async () => {
        const saved = await saveSystem($state.snapshot(c), JSON.parse(orig) as SysCfg);
        noteSelfName(saved.hostname); // every screen shows the new name now
        cfg = saved;
        orig = JSON.stringify(saved);
        await call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
        bumpDeviceConfig();
      },
      tr('administration.systemSettingsApplied', 'System settings applied'),
      'Could not apply changes'
    );
  }
  const syncTime = () =>
    run(
      async () => {
        await syncTimeWithBrowser();
        routerTime = await getLocalTime();
      },
      tr('administration.routerClockSynced', 'Router clock synced'),
      'Could not sync router time'
    );
  async function applyNtp(): Promise<boolean> {
    const { servers, problem } = ntpServerList(ntpServers);
    if (refused(problem)) return false;
    return run(
      async () => {
        await saveNtp(ntpEnabled, servers);
        ntpOrig = ntpNow();
      },
      tr('administration.ntpTimeServersUpdated', 'NTP time servers updated'),
      'Could not update NTP settings'
    );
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
    if (refused(adminPasswordProblem(pw1, pw2))) return false;
    return run(
      async () => {
        await setPassword(pw1);
        pw1 = pw2 = '';
      },
      tr('administration.routerPasswordChanged', 'Router password changed'),
      'Could not change password'
    );
  }
  async function applySsh(): Promise<boolean> {
    const c = ssh;
    if (!c || refused(sshPortProblem(c.port))) return false;
    return run(
      async () => {
        await saveSsh($state.snapshot(c));
        sshOrig = JSON.stringify(c);
      },
      tr('administration.sshSettingsSaved', 'SSH settings saved'),
      'Could not save SSH settings'
    );
  }
  const rereadLeds = async () => {
    leds = await loadLeds().catch(() => leds);
  };
  async function toggleLeds(on: boolean) {
    const ok = on ? 'Status LEDs turned on' : 'Status LEDs turned off (Night mode)';
    await run(() => setAllLeds(on).then(rereadLeds), ok, 'Could not update LEDs');
  }
  async function saveSingleLed(led: LedCfg) {
    const ok = tr('administration.ledUpdated', 'LED "{name}" updated', { name: led.name });
    await run(() => saveLed($state.snapshot(led)).then(rereadLeds), ok, `Could not save LED "${led.name}"`);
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
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('administration.hostnameClockNtpPasswordSsh', 'Hostname, clock & NTP, password, SSH keys, HTTPS access, LEDs, and power.')}</p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-100"></div>
      <div class="skel u-h-100"></div>
    </div>
  </div>
{:else if error || !cfg}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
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
    onSyncTime={() => void syncTime()}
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
    <AdminPower {busy} onReboot={() => void run(reboot, '', 'Could not reboot router')} />
  {/if}

  <LuciMap maxWidth="740px" rows={ADMIN_LUCI_ROWS} />
{/if}
