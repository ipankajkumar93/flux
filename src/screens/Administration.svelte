<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { noteSelfName } from '../lib/nodeNames';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import TagInput from '../components/TagInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import LedDeviceSelect from '../components/LedDeviceSelect.svelte';
  import {
    loadSystem, saveSystem, setPassword, reboot, loadTimezones, getLocalTime, syncTimeWithBrowser,
    loadNtp, saveNtp, loadSsh, saveSsh, sshLockoutProblem, loadHttpsRedirect, setHttpsRedirect, loadLeds, loadLedNetDevices, setAllLeds, saveLed,
    TIMEZONES, normalizeTimezoneChoice, loadRebootSchedule, saveRebootSchedule, loadDefaultPage, setDefaultPage,
    type SysCfg, type TzEntry, type SshCfg, type LedCfg, type LedNetDeviceOption, type RebootSchedule
  } from '../lib/system';
  import { hostnameProblem, isHostnameOrIp, isIntIn, passwordProblem } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session, go, bumpDeviceConfig } from '../lib/stores';
  import { call } from '../lib/ubus';
  import { FileStat, callChecked } from '../lib/schemas';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let cfg: SysCfg | null = null;
  let orig = '';
  let timezones: TzEntry[] = TIMEZONES;
  let routerTime: number | null = null;
  let ntpEnabled = true;
  let ntpServers = '';
  let ssh: SshCfg | null = null;
  let httpsRedirect = false;
  let leds: LedCfg[] = [];
  let netDevices: LedNetDeviceOption[] = [];

  let loading = true;
  let error = '';
  let busy = false;
  let pw1 = '';
  let pw2 = '';
  let confirmReboot = false;

  let sched: RebootSchedule = { enabled: false, hour: 4, minute: 0, day: '*' };
  let schedBusy = false;
  const DOW = [
    { v: '*', label: 'Every day' },
    { v: '1', label: 'Monday' }, { v: '2', label: 'Tuesday' }, { v: '3', label: 'Wednesday' },
    { v: '4', label: 'Thursday' }, { v: '5', label: 'Friday' }, { v: '6', label: 'Saturday' },
    { v: '0', label: 'Sunday' }
  ];
  $: schedTime = String(sched.hour).padStart(2, '0') + ':' + String(sched.minute).padStart(2, '0');
  function onSchedTime(e: Event) {
    const [h, m] = (e.target as HTMLInputElement).value.split(':');
    sched.hour = Math.min(23, Math.max(0, +(h ?? '') || 0));
    sched.minute = Math.min(59, Math.max(0, +(m ?? '') || 0));
  }

  let ntpOrig = '';
  let sshOrig = '';
  let schedOrig = '';

  let home = false;
  let homeBusy = false;
  let hasLuci = false;
  async function checkLuciInstalled() {
    try {
      const r = await callChecked(FileStat, 'file', 'stat', { path: '/www/cgi-bin/luci' }, { retries: 0 });
      if (r.type || r.size != null || r.inode != null) {
        hasLuci = true;
        return;
      }
    } catch { /* fall back below */ }
    if (typeof fetch !== 'undefined') {
      fetch('/cgi-bin/luci', { method: 'HEAD' }).then((res) => { if (res.ok || res.status === 403) hasLuci = true; }).catch(() => {});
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
        loadRebootSchedule().catch(() => sched),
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
    } catch { error = 'Could not read the system configuration.'; }
    finally { loading = false; }
  }
  onMount(() => {
    void load();
    void checkLuciInstalled();
  });

  $: dirty = cfg ? JSON.stringify(cfg) !== orig : false;

  function onZone(e: Event) {
    const zn = (e.target as HTMLSelectElement).value;
    const tz = timezones.find((t) => t.zonename === zn) ?? TIMEZONES.find((t) => t.zonename === zn);
    if (cfg && tz) { cfg.zonename = tz.zonename; cfg.timezone = tz.timezone; }
  }
  async function applySystem(): Promise<boolean> {
    if (!cfg) return false;
    const origHost = orig ? (JSON.parse(orig) as SysCfg).hostname : '';
    const badHost = cfg.hostname === origHost ? '' : hostnameProblem(cfg.hostname); // unchanged LuCI name is fine
    if (badHost) { toast(badHost, 'error'); return false; }
    busy = true;
    try {
      await saveSystem(cfg);
      noteSelfName(cfg.hostname); // every screen shows the new name now
      orig = JSON.stringify(cfg);
      await call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
      bumpDeviceConfig();
      toast('System settings applied');
      return true;
    }
    catch (e) { toast(failText('Could not apply changes', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function syncTime() {
    busy = true;
    try { await syncTimeWithBrowser(); routerTime = await getLocalTime(); toast('Router clock synced'); }
    catch (e) { toast(failText('Could not sync router time', e), 'error'); }
    finally { busy = false; }
  }
  async function applyNtp(): Promise<boolean> {
    const servers = ntpServers.trim().split(/[\s,;]+/).filter(Boolean);
    const badNtp = servers.find((v) => !isHostnameOrIp(v));
    if (badNtp !== undefined) { toast(`"${badNtp}" is not a valid NTP server name or address`, 'error'); return false; }
    busy = true;
    try {
      await saveNtp(ntpEnabled, servers);
      ntpOrig = JSON.stringify({ enabled: ntpEnabled, servers: ntpServers });
      toast('NTP time servers updated');
      return true;
    } catch (e) { toast(failText('Could not update NTP settings', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function toggleHome(e: Event) {
    const el = e.target as HTMLInputElement;
    homeBusy = true;
    try { await setDefaultPage(el.checked); home = el.checked; toast(home ? 'Flux is now the default page' : 'Default page restored'); }
    catch (e) { el.checked = home; toast(failText('Could not change default page', e), 'error'); }
    finally { homeBusy = false; }
  }
  async function toggleHttps(e: Event) {
    const el = e.target as HTMLInputElement;
    busy = true;
    const want = el.checked;
    try {
      await setHttpsRedirect(want);
      const prev = httpsRedirect;
      httpsRedirect = want;
      const toHttps = want && typeof location !== 'undefined' && location.protocol === 'http:';
      startRollbackConfirm(want ? 'HTTPS redirect on' : 'HTTPS redirect off', {
        timeout: 120,
        configs: ['uhttpd'],
        ...(toHttps ? { newProtocol: 'https:' as const } : {}),
        warnings: toHttps
          ? ['This page moves to https://. If your browser warns about the router\'s self-signed certificate, accept it, then press Keep before the timer ends.']
          : [],
        onRevert: () => { httpsRedirect = prev; el.checked = prev; }
      });
    } catch (err: any) {
      el.checked = httpsRedirect;
      toast(err?.message || 'Could not update HTTPS redirect', 'error');
    } finally { busy = false; }
  }
  async function changePassword(): Promise<boolean> {
    const bad = passwordProblem(pw1, { maxLen: 128, label: 'Admin password' });
    if (bad) { toast(bad, 'error'); return false; }
    if (pw1 !== pw2) { toast('Passwords do not match', 'error'); return false; }
    busy = true;
    try { await setPassword(pw1); pw1 = pw2 = ''; toast('Router password changed'); return true; }
    catch (e) { toast(failText('Could not change password', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function applySsh(): Promise<boolean> {
    if (!ssh) return false;
    if (!isIntIn(ssh.port, 1, 65535)) { toast('SSH port must be between 1 and 65535', 'error'); return false; }
    busy = true;
    try { await saveSsh(ssh); sshOrig = JSON.stringify(ssh); toast('SSH settings saved'); return true; }
    catch (e) { toast(failText('Could not save SSH settings', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function toggleLeds(on: boolean) {
    busy = true;
    try { await setAllLeds(on); toast(on ? 'Status LEDs turned on' : 'Status LEDs turned off (Night mode)'); leds = await loadLeds().catch(() => leds); }
    catch (e) { toast(failText('Could not update LEDs', e), 'error'); }
    finally { busy = false; }
  }
  async function saveSingleLed(led: LedCfg) {
    busy = true;
    try { await saveLed(led); toast(`LED "${led.name}" updated`); leds = await loadLeds().catch(() => leds); }
    catch (e) { toast(failText(`Could not save LED "${led.name}"`, e), 'error'); }
    finally { busy = false; }
  }
  async function applySchedule(): Promise<boolean> {
    schedBusy = true;
    try {
      await saveRebootSchedule(sched);
      schedOrig = JSON.stringify(sched);
      toast(sched.enabled ? 'Scheduled reboot saved' : 'Scheduled reboot turned off');
      return true;
    } catch (e) { toast(failText('Could not save schedule', e), 'error'); return false; }
    finally { schedBusy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Administration settings',
    isDirty: () => {
      if ($session.readOnly) return false;
      const ntpDirty = Boolean(ntpOrig && JSON.stringify({ enabled: ntpEnabled, servers: ntpServers }) !== ntpOrig);
      const sshDirty = Boolean(ssh && sshOrig && JSON.stringify(ssh) !== sshOrig);
      const schedDirty = Boolean(schedOrig && JSON.stringify(sched) !== schedOrig);
      const pwDirty = Boolean(pw1 || pw2);
      return dirty || ntpDirty || sshDirty || schedDirty || pwDirty;
    },
    save: async () => {
      if (dirty && !(await applySystem())) return false;
      if (ntpOrig && JSON.stringify({ enabled: ntpEnabled, servers: ntpServers }) !== ntpOrig && !(await applyNtp())) return false;
      if ((pw1 || pw2) && !(await changePassword())) return false;
      if (ssh && sshOrig && JSON.stringify(ssh) !== sshOrig && !(await applySsh())) return false;
      if (schedOrig && JSON.stringify(sched) !== schedOrig && !(await applySchedule())) return false;
      return true;
    },
    discard: () => {
      if (orig) cfg = JSON.parse(orig);
      if (ntpOrig) { const s = JSON.parse(ntpOrig); ntpEnabled = s.enabled; ntpServers = s.servers; }
      if (sshOrig) ssh = JSON.parse(sshOrig);
      if (schedOrig) sched = JSON.parse(schedOrig);
      pw1 = pw2 = '';
    }
  }));
  async function doReboot() {
    confirmReboot = false; busy = true;
    try { await reboot(); }
    catch (e) { toast(failText('Could not reboot router', e), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Hostname, clock &amp; NTP, password, SSH keys, HTTPS access, LEDs, and power.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:100px"></div><div class="skel" style="height:100px"></div></div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h"><h2>General</h2></div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">Hostname<Help text="The hostname shown on your network and in the title bar (not the login username)." /></div><div class="ctl"><input type="text" bind:value={cfg.hostname} disabled={$session.readOnly} /></div></div>
      <div class="form-row"><div class="lbl">Time zone<Help text="Sets the clock used for logs and schedules." /></div>
        <div class="ctl"><select value={cfg.zonename} on:change={onZone} disabled={$session.readOnly}>{#each timezones as t}<option value={t.zonename}>{t.zonename}</option>{/each}</select></div></div>
      {#if routerTime != null}
        <div class="form-row"><div class="lbl">Router clock</div>
          <div class="ctl" style="flex-wrap:wrap">
            <div class="ro-box"><div class="ro-row"><span class="ro-tag">Time</span><span class="ro-val mono">{new Date(routerTime * 1000).toLocaleString()}</span></div></div>
            {#if !$session.readOnly}<button class="btn sm" type="button" on:click={syncTime} disabled={busy}>Sync with browser</button>{/if}
          </div>
        </div>
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applySystem} disabled={!dirty || busy}>Apply</button></div>{/if}
    </div>
  </div>

  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h"><h2>NTP Time Sync</h2><span class="statechip {ntpEnabled ? 'st-ok' : 'st-sched'}">{ntpEnabled ? 'Active' : 'Off'}</span></div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">Enable NTP client</div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={ntpEnabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {#if ntpEnabled}
        <div class="form-row"><div class="lbl">NTP servers<Help text="Time servers used to keep the router clock accurate." /></div><div class="ctl"><TagInput bind:value={ntpServers} sep=" " placeholder="0.openwrt.pool.ntp.org" disabled={$session.readOnly ?? false} /></div></div>
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applyNtp} disabled={busy}>Save NTP</button></div>{/if}
    </div>
  </div>

  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h"><h2>Web Access &amp; Default page</h2></div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">Open Flux at http://router/<Help text="Makes Flux the default landing page while LuCI stays at /cgi-bin/luci." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" checked={home} disabled={homeBusy || $session.readOnly} on:change={toggleHome} /><span class="track"></span><span class="knob"></span></label>
          {#if hasLuci}<a class="hint" href="/cgi-bin/luci" target="_blank" rel="noopener">Open LuCI</a>{/if}</div></div>
      <div class="form-row" style="border:0"><div class="lbl">Redirect HTTP to HTTPS<Help text="Forces encrypted HTTPS connections to the web UI (requires TLS certificate / flux-full)." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" checked={httpsRedirect} disabled={busy || $session.readOnly} on:change={toggleHttps} /><span class="track"></span><span class="knob"></span></label></div></div>
    </div>
  </div>

  {#if !$session.readOnly}
    <div class="panel" style="max-width:740px;margin-bottom:18px">
      <div class="panel-h"><h2>Router password</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">New password</div><div class="ctl"><PasswordInput bind:value={pw1} policy={true} maxLen={128} style="width:min(300px,100%);min-width:0" /></div></div>
        <div class="form-row"><div class="lbl">Confirm</div><div class="ctl"><PasswordInput bind:value={pw2} style="width:min(300px,100%);min-width:0" /></div></div>
        <div class="form-actions"><button class="btn primary" on:click={changePassword} disabled={busy || Boolean(passwordProblem(pw1, { maxLen: 128, label: 'Admin password' })) || pw1 !== pw2}>Change password</button></div>
      </div>
    </div>
  {/if}

  {#if ssh?.installed}
    <div class="panel" style="max-width:740px;margin-bottom:18px">
      <div class="panel-h"><h2>SSH Access (Dropbear)</h2><span class="statechip st-ok">Port {ssh.port || '22'}</span></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">SSH Port</div><div class="ctl"><input type="text" class="mono" bind:value={ssh.port} style="width:100px" disabled={$session.readOnly} /></div></div>
        <div class="form-row"><div class="lbl">Password authentication</div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={ssh.passwordAuth} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row"><div class="lbl">Allow root password login</div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={ssh.rootPasswordAuth} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row" style="align-items:flex-start">
          <div class="lbl">Authorized SSH Keys<Help text="Public keys (~/.ssh/id_ed25519.pub) allowed to log in without a password." /></div>
          <div class="ctl" style="flex:1"><textarea rows="3" bind:value={ssh.keys} placeholder="ssh-ed25519 AAAA…" disabled={$session.readOnly}></textarea></div>
        </div>
        {#if sshLockoutProblem(ssh)}<div class="top-banner banner-warn" role="alert" style="margin:0 0 12px">{sshLockoutProblem(ssh)}</div>{/if}
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applySsh} disabled={busy || Boolean(sshLockoutProblem(ssh))}>Save SSH</button></div>{/if}
      </div>
    </div>
  {/if}

  {#if !$session.readOnly}
    <div class="panel" style="max-width:740px;margin-bottom:18px">
      <div class="panel-h"><h2>Status LEDs (Night Mode)</h2><span class="sub">{leds.length} LEDs</span></div>
      <div class="panel-b">
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          {#if leds.length}
            <button class="btn" on:click={() => toggleLeds(false)} disabled={busy}>Turn all LEDs off</button>
            <button class="btn" on:click={() => toggleLeds(true)} disabled={busy}>Turn LEDs on</button>
          {/if}
          <button class="btn sm" type="button" on:click={() => go('hub-system', 'leds')}>Open LED Config ›</button>
        </div>
        {#if leds.length}
          <details class="adv">
            <summary>Per-LED trigger rules (LuCI LED Configuration)</summary>
            <div class="advb">
              {#each leds as led}
                <div class="form-row">
                  <div class="lbl"><b>{led.name}</b>{#if led.sysfs}<small class="mono">{led.sysfs}</small>{/if}</div>
                  <div class="ctl" style="flex-wrap:wrap">
                    <select bind:value={led.trigger} disabled={busy}>
                      {#each led.triggers as tr}<option value={tr.value}>{tr.label}</option>{/each}
                      {#if !led.triggers.some((x) => x.value === led.trigger)}<option value={led.trigger}>{led.trigger}</option>{/if}
                    </select>
                    {#if led.trigger === 'netdev'}
                      <LedDeviceSelect bind:value={led.dev} options={netDevices} disabled={busy} ariaLabel="Network device for {led.name || led.id}" minWidth="200px" />
                    {/if}
                    <button class="btn sm primary" type="button" on:click={() => saveSingleLed(led)} disabled={busy}>Save</button>
                  </div>
                </div>
              {/each}
            </div>
          </details>
        {/if}
      </div>
    </div>
  {/if}

  <div class="panel" style="max-width:740px;margin-bottom:18px">
    <div class="panel-h"><h2>Scheduled reboot</h2><span class="statechip {sched.enabled ? 'st-ok' : 'st-sched'}">{sched.enabled ? 'Active' : 'Optional'}</span></div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">Reboot automatically<Help text="Restart the router on a schedule. The network drops for about a minute." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={sched.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {#if sched.enabled}
        <div class="form-row"><div class="lbl">When</div>
          <div class="ctl">
            <select bind:value={sched.day} disabled={$session.readOnly}>{#each DOW as d}<option value={d.v}>{d.label}</option>{/each}</select>
            <span class="hint">at</span>
            <input type="time" value={schedTime} on:change={onSchedTime} disabled={$session.readOnly} />
          </div></div>
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applySchedule} disabled={schedBusy}>{schedBusy ? 'Saving…' : 'Save schedule'}</button></div>{/if}
    </div>
  </div>

  {#if !$session.readOnly}
    <div class="panel" style="max-width:740px">
      <div class="panel-h"><h2>Power</h2></div>
      <div class="panel-b" style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center">
        <p class="hint" style="margin:0">Restart the router manually. Wi-Fi and internet connections will drop briefly.</p>
        <button class="btn danger" on:click={() => (confirmReboot = true)} disabled={busy}>Reboot router</button>
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={[
    { what: 'Hostname, timezone & NTP time servers', luci: 'System → System (General Settings & Time Synchronization)', config: '/etc/config/system' },
    { what: 'Router root password & SSH (Dropbear) port / password login / key access', luci: 'System → Administration (Router Password & SSH Access)', config: '/etc/config/dropbear' },
    { what: 'HTTPS redirect for web admin interface', luci: 'System → Administration → HTTP(S) Access', config: '/etc/config/uhttpd' },
    { what: 'Status LEDs (Night Mode)', luci: 'System → LED Configuration', config: '/etc/config/system' },
    { what: 'Scheduled reboot', luci: 'System → Scheduled Tasks', config: '/etc/crontabs/root' },
    { what: 'Manual router reboot', luci: 'System → Reboot' }
  ]} />
{/if}

<Modal
  open={confirmReboot}
  title="Reboot router now?"
  message="Your internet and Wi-Fi will drop for about a minute. This page will automatically reconnect when the router comes back."
  confirmLabel="Reboot now"
  danger={true}
  {busy}
  onCancel={() => (confirmReboot = false)}
  onConfirm={doReboot}
/>
