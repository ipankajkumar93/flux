// Flux Mesh Wi-Fi — drives `flux.mesh` rpcd helper and `usteer` / `dawn` roaming & steering.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
));

const ROAM_ASSIST_LEVELS = [
  { v: '-80', label: '-80 dBm' },
  { v: '-75', label: '-75 dBm' },
  { v: '-70', label: '-70 dBm' }
];

const usteerThresholds = (level) => {
  if (level === 'off') {
    return { roam_scan_snr: '0', roam_trigger_snr: '0', min_snr: '0', min_snr_kick_delay: '0' };
  }
  const n = Number(level);
  const v = (n === -80 || n === -75 || n === -70) ? n : -75;
  return {
    roam_scan_snr: String(v + 10),
    roam_trigger_snr: String(v + 5),
    min_snr: String(v),
    min_snr_kick_delay: '5000'
  };
};

const normalizeRoamAssist = (raw) => {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '0' || s === 'off') return 'off';
  const n = Number(s);
  if (!Number.isFinite(n) || n >= 0) return 'off';
  if (n <= -78) return '-80';
  if (n <= -73) return '-75';
  return '-70';
};

const lanApIfacesFromWireless = (cfg) => {
  const out = [];
  for (const [sec, val] of Object.entries(cfg || {})) {
    if (!val || val['.type'] !== 'wifi-iface') continue;
    const mode = String(val.mode || '');
    if (mode && mode !== 'ap') continue;
    const net = val.network;
    const nets = Array.isArray(net) ? net.map(String) : String(net || '').split(/\s+/).filter(Boolean);
    if (!nets.length || nets.includes('lan')) out.push([sec, val]);
  }
  return out;
};

async function loadSteeringState(info, api) {
  const rcList = await api.ubus.call('rc', 'list', {}, { retries: 0 }).catch(() => ({}));
  const canUci = typeof api.ubus?.uciGet === 'function';
  const [usteerRes, dawnRes] = canUci
    ? await Promise.all([
        api.ubus.uciGet('usteer').catch(() => null),
        api.ubus.uciGet('dawn').catch(() => null)
      ])
    : [null, null];

  const usteerVals = (usteerRes && usteerRes.values) || {};
  const dawnVals = (dawnRes && dawnRes.values) || {};
  const usteerEntry = Object.entries(usteerVals).find(([, v]) => v && v['.type'] === 'usteer');
  const dawnMetrics = Object.entries(dawnVals).filter(([, v]) => v && v['.type'] === 'metric');

  const hasUsteer = Boolean(
    info?.usteer || info?.engine === 'usteer' || rcList?.usteer || usteerEntry
  );
  const hasDawn = Boolean(
    info?.dawn || info?.engine === 'dawn' || rcList?.dawn || dawnMetrics.length > 0
  );
  const engine = hasUsteer ? 'usteer' : hasDawn ? 'dawn' : 'none';

  if (engine === 'usteer') {
    const secName = usteerEntry ? usteerEntry[0] : '';
    const sec = (usteerEntry ? usteerEntry[1] : {}) || {};
    const bandSteering = Number(sec.load_balancing_threshold || 0) > 0 && Number(sec.band_steering_threshold || 0) > 0;
    const roamAssist = normalizeRoamAssist(sec.min_snr ?? sec.roam_trigger_snr ?? '0');
    return { engine, usteerSection: secName, dawnVals, bandSteering, roamAssist };
  }

  if (engine === 'dawn') {
    const secGlobal = dawnVals.global || {};
    const secA = dawnVals['802_11a'] || {};
    const secG = dawnVals['802_11g'] || {};
    const bandSteering = Number(secA.initial_score || 0) > Number(secG.initial_score || 0);
    const kicking = String(secGlobal.kicking || '0') !== '0';
    const roamAssist = kicking ? normalizeRoamAssist(secA.low_rssi_val ?? secG.low_rssi_val ?? '-80') : 'off';
    return { engine, usteerSection: '', dawnVals, bandSteering, roamAssist };
  }

  return { engine: 'none', usteerSection: '', dawnVals: {}, bandSteering: false, roamAssist: 'off' };
}

async function saveSteeringState(api, state, next) {
  if (state.engine === 'none') {
    throw new Error('Install usteer (or dawn fallback) to configure steering.');
  }
  const ch = await api.ubus.call('uci', 'changes', {}).catch(() => ({}));
  const pending = (ch && ch.changes) || {};
  for (const cfg of [state.engine, 'wireless']) {
    if (Array.isArray(pending[cfg]) && pending[cfg].length) {
      throw new Error(`Uncommitted changes exist in ${cfg} (e.g. from LuCI). Commit or discard them first.`);
    }
  }

  let stagedAny = false;
  if (state.engine === 'usteer') {
    const vals = {
      network: 'lan',
      ...(next.bandSteering
        ? {
            assoc_steering: '1',
            load_balancing_threshold: '1',
            band_steering_threshold: '5',
            band_steering_min_snr: '-65',
            signal_diff_threshold: '8'
          }
        : {
            assoc_steering: '0',
            load_balancing_threshold: '0',
            band_steering_threshold: '0'
          }),
      ...usteerThresholds(next.roamAssist)
    };
    if (state.usteerSection) {
      await api.ubus.uciSet('usteer', state.usteerSection, vals);
    } else {
      const added = await api.ubus.uciAdd('usteer', 'usteer', undefined, {
        syslog: '1', local_mode: '0', ipv6: '0', debug_level: '2', ...vals
      });
      state.usteerSection = (added && added.section) || '@usteer[0]';
    }
    stagedAny = true;
  } else if (state.engine === 'dawn') {
    const upsertMetric = async (name, values) => {
      if (state.dawnVals && state.dawnVals[name]) {
        await api.ubus.uciSet('dawn', name, values);
      } else {
        await api.ubus.uciAdd('dawn', 'metric', name, values);
      }
    };
    await upsertMetric('global', { kicking: next.roamAssist === 'off' ? '0' : '3' });
    await upsertMetric('802_11a', {
      initial_score: next.bandSteering ? '180' : '100',
      low_rssi_val: next.roamAssist === 'off' ? '-80' : next.roamAssist
    });
    await upsertMetric('802_11g', {
      initial_score: '100',
      low_rssi_val: next.roamAssist === 'off' ? '-80' : next.roamAssist
    });
    stagedAny = true;
  }

  const needKv = Boolean(next.roamingOn || next.bandSteering || next.roamAssist !== 'off');
  const wRes = await api.ubus.uciGet('wireless').catch(() => null);
  for (const [sec, val] of lanApIfacesFromWireless(wRes && wRes.values)) {
    if (needKv) {
      const patch = {};
      if (String(val.ieee80211k || '') !== '1') patch.ieee80211k = '1';
      if (String(val.ieee80211v || '') !== '1') patch.ieee80211v = '1';
      if (String(val.bss_transition || '') !== '1') patch.bss_transition = '1';
      if (Object.keys(patch).length) {
        await api.ubus.uciSet('wireless', sec, patch);
        stagedAny = true;
      }
    } else {
      for (const opt of ['ieee80211k', 'ieee80211v', 'bss_transition']) {
        if (val[opt] !== undefined) {
          await api.ubus.uciDelete('wireless', sec, opt);
          stagedAny = true;
        }
      }
    }
  }

  if (stagedAny) await api.ubus.uciApply();
  await api.ubus.call('rc', 'init', { name: state.engine, action: 'restart' }).catch(() => {});
}

export default {
  id: 'mesh',
  title: 'Mesh Wi-Fi',
  group: 'Network',
  icon: 'i-ext',
  order: 5,
  commands: [{ label: 'Open Mesh Wi-Fi', run: () => { location.hash = 'hub-wifi/mesh'; } }],

  mount(container, api) {
    let alive = true;

    const notInstalled = () => `
      <div class="page-head"><div><div class="breadcrumb">Wi-Fi &amp; Mesh</div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>
      <div class="panel" style="max-width:720px"><div class="panel-b">
        <p style="margin:0 0 6px"><b>Mesh isn't set up on this router yet.</b></p>
        <p class="hint" style="margin:0 0 10px">Install Flux with the <span class="mono">flux-mesh</span> package to enable it. It adds seamless roaming
          (<span class="mono">usteer</span>) and mesh discovery (<span class="mono">umdns</span>), and a small helper this screen talks to.</p>
        <p class="hint" style="margin:0">On each router in your mesh: <span class="mono">apk add flux-full flux-mesh</span>, then reopen this screen.</p>
      </div></div>`;

    const loading = (msg) => `
      <div class="page-head"><div><div class="breadcrumb">Wi-Fi &amp; Mesh</div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>
      <div class="panel" style="max-width:720px"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">${esc(msg)}</div></div>`;

    const roleLabel = (r, m) => (r === 'controller' ? 'Gateway' : m === 'monitor' ? 'Monitored AP' : r === 'agent' ? 'Adopted AP' : 'Standalone');

    const view = (info, status, nodes, steer) => {
      const n = (Array.isArray(nodes) ? nodes : []).filter((x) => x.mode !== 'monitor');
      const rows = n.length ? n.map((x) => {
        const rowCls = x.self ? 'mx-row-self' : x.role === 'controller' ? 'mx-row-main' : '';
        const roleTxt = roleLabel(x.role, x.mode);
        const roleHtml = x.role === 'controller'
          ? `<span class="statechip st-gw">${esc(roleTxt)}</span>`
          : x.mode === 'monitor'
            ? `<span class="statechip st-sched">${esc(roleTxt)}</span>`
            : x.role === 'agent'
              ? `<span class="statechip st-ok">${esc(roleTxt)}</span>`
              : esc(roleTxt);
        const linkHtml = x.online === false
          ? '<span class="statechip st-paused">Offline</span>'
          : x.self
            ? '<span class="statechip st-sched">This router</span>'
            : x.signal != null && x.signal !== ''
              ? `<span class="chip" style="margin:0">Wireless (${esc(x.signal)}dBm)</span>`
              : `<span class="chip" style="margin:0">${esc(x.backhaul === 'wireless' ? 'Wireless' : 'Wired')}</span>`;
        return `
        <tr class="${rowCls}">
          <td><div class="cname"><span class="mi"><svg width="17" height="17" aria-hidden="true"><use href="#d-router"/></svg></span>
            <span><b>${esc(x.name || x.ip || 'node')}</b><small class="mono">${esc(x.ip || '')}</small></span></div></td>
          <td>${roleHtml}</td>
          <td>${linkHtml}</td>
        </tr>`;
      }).join('') : `<tr><td colspan="3" style="color:var(--muted);padding:18px">Only this router so far.</td></tr>`;

      const inMesh = status.role === 'controller' || status.role === 'agent';
      const engLabel = steer.engine === 'usteer'
        ? ' · usteer'
        : steer.engine === 'dawn'
          ? ' · dawn (fallback)'
          : '';
      const steerTip = steer.engine === 'none'
        ? `<div class="hint" style="margin-top:8px">Tip: install <span class="mono">usteer</span> to enable Band Steering and Roaming Assistant.</div>`
        : steer.engine === 'dawn'
          ? `<div class="hint" style="margin-top:8px">Using <span class="mono">dawn</span> fallback. Install <span class="mono">usteer</span> for OpenWrt’s recommended roaming &amp; band steering engine.</div>`
          : '';
      const assistEnabled = steer.roamAssist !== 'off';
      const assistLevel = ROAM_ASSIST_LEVELS.some((o) => o.v === steer.roamAssist) ? steer.roamAssist : '-75';
      const assistSegs = ROAM_ASSIST_LEVELS.map((o) => {
        const active = assistLevel === o.v;
        const disabled = steer.engine === 'none' || !assistEnabled;
        return `<button type="button" class="mx-roamassist-opt${active ? ' active' : ''}" data-val="${esc(o.v)}" aria-pressed="${active ? 'true' : 'false'}" style="padding:7px 11px" ${disabled ? 'disabled' : ''}>${esc(o.label)}</button>`;
      }).join('');

      return `
      <div class="page-head"><div><div class="breadcrumb">Wi-Fi &amp; Mesh</div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>

      <div class="tiles" style="grid-template-columns:repeat(3,1fr);max-width:720px;margin:0 auto 18px">
        <div class="tile"><div class="k">This router</div><div class="v" style="font-size:16px;margin-top:11px">${esc(roleLabel(status.role, status.mode))}</div></div>
        <div class="tile"><div class="k">Backhaul</div><div class="v" style="font-size:16px;margin-top:11px">${esc(status.backhaul || 'wired')}</div></div>
        <div class="tile"><div class="k">Routers</div><div class="v">${n.length || 1}</div></div>
      </div>

      <div class="panel" style="max-width:720px;margin-bottom:16px">
        <div class="panel-h"><h2>Smart Wi-Fi &amp; Roaming</h2><span class="sub">802.11r / k / v${engLabel}</span></div>
        <div class="panel-b">
          <div class="form-row">
            <div class="lbl">Seamless roaming
              <small>Hand devices between routers automatically</small></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" class="mx-roam" ${status.roaming ? 'checked' : ''}/>
              <span class="track"></span><span class="knob"></span></label></div>
          </div>
          <div class="form-row">
            <div class="lbl">Band Steering
              <small>Nudge devices that support both bands to 5 GHz, which is faster and less crowded.</small></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" class="mx-bandsteer" ${steer.bandSteering ? 'checked' : ''} ${steer.engine === 'none' ? 'disabled' : ''}/>
              <span class="track"></span><span class="knob"></span></label></div>
          </div>
          <div class="form-row" style="border:0">
            <div class="lbl">Roaming assistant
              <small>Ask devices whose signal drops below selected value to move to a closer access point.</small></div>
            <div class="ctl" style="gap:60px;align-items:center">
              <label class="toggle"><input type="checkbox" class="mx-roamassist-toggle" ${assistEnabled ? 'checked' : ''} ${steer.engine === 'none' ? 'disabled' : ''}/>
                <span class="track"></span><span class="knob"></span></label>
              <div class="seg seg-inline mx-roamassist mx-assist-row${assistEnabled ? '' : ' off'}" role="group" aria-label="Roaming assistant threshold" style="transition:opacity .15s;${assistEnabled ? '' : 'opacity:.55'}">
                ${assistSegs}
              </div>
            </div>
          </div>
          ${steerTip}
        </div>
      </div>

      <div class="panel" style="max-width:720px">
        <div class="panel-h">
          <h2>Routers in this mesh <span class="cnt-pill">${n.length || 1}</span></h2>
          <button class="btn sm mx-refresh" type="button" style="min-width:auto;height:30px;padding:0 10px;margin-left:auto"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 11-2.64-6.36"/><path d="M21 3v6h-6"/></svg> Refresh</button>
          ${inMesh ? '<button class="btn sm danger mx-leave" type="button" style="min-width:auto;height:30px;padding:0 12px">Leave Mesh</button>' : ''}
        </div>
        <div style="overflow-x:auto"><table class="clients">
          <thead><tr><th>Router</th><th>Role</th><th>Link</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>`;
    };

    const setHTML = (html) => { if (alive) container.innerHTML = html; };

    async function render(forceRefresh = false) {
      setHTML(loading(forceRefresh ? 'Refreshing mesh routers…' : 'Checking mesh status…'));
      let info, status, nodes, steerState;
      try {
        status = await api.ubus.call('flux.mesh', 'status', {});
      } catch (e) {
        setHTML(notInstalled());
        return;
      }
      const [infoRes, nodesRes] = await Promise.all([
        api.ubus.call('flux.mesh', 'info', {}).catch(() => ({})),
        api.ubus.call('flux.mesh', 'nodes', forceRefresh ? { refresh: true } : {}).catch(() => ({ nodes: [] }))
      ]);
      info = infoRes || {};
      nodes = nodesRes && nodesRes.nodes;
      steerState = await loadSteeringState(info, api);
      if (!alive) return;

      setHTML(view(info, status || {}, nodes || [], steerState));

      const roam = container.querySelector('.mx-roam');
      const bandSteer = container.querySelector('.mx-bandsteer');
      const assistToggle = container.querySelector('.mx-roamassist-toggle');
      const assistRow = container.querySelector('.mx-assist-row');
      const roamAssistBtns = typeof container.querySelectorAll === 'function'
        ? Array.from(container.querySelectorAll('.mx-roamassist-opt'))
        : [];
      let currentAssistLevel = ROAM_ASSIST_LEVELS.some((o) => o.v === steerState.roamAssist)
        ? steerState.roamAssist
        : '-75';
      let steerQueue = Promise.resolve();

      const syncAssistUi = (enabled, level) => {
        currentAssistLevel = level;
        const canEdit = steerState.engine !== 'none';
        if (assistRow) {
          if (assistRow.classList) assistRow.classList.toggle('off', !enabled);
          if (assistRow.style) assistRow.style.opacity = enabled ? '' : '.55';
        }
        for (const b of roamAssistBtns) {
          const isMatch = b.getAttribute && b.getAttribute('data-val') === level;
          if (b.classList) b.classList.toggle('active', Boolean(isMatch));
          if (typeof b.setAttribute === 'function') {
            b.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
          }
          b.disabled = !canEdit || !enabled;
        }
      };

      if (roam) roam.addEventListener('change', async () => {
        roam.disabled = true;
        try {
          await api.ubus.call('flux.mesh', 'set_roaming', { enable: roam.checked });
          api.toast(roam.checked ? 'Seamless roaming turned on' : 'Seamless roaming turned off');
        } catch {
          roam.checked = !roam.checked;
          api.toast('Could not change roaming');
        } finally {
          roam.disabled = false;
        }
      });

      const enqueueSteerSave = (revertFn, okMsg, lockEl) => {
        if (lockEl) lockEl.disabled = true;
        const run = steerQueue.then(async () => {
          const next = {
            roamingOn: Boolean(roam && roam.checked),
            bandSteering: Boolean(bandSteer && bandSteer.checked),
            roamAssist: (assistToggle && assistToggle.checked) ? currentAssistLevel : 'off'
          };
          await saveSteeringState(api, steerState, next);
          steerState.bandSteering = next.bandSteering;
          steerState.roamAssist = next.roamAssist;
          api.toast(okMsg);
        }).catch((err) => {
          revertFn();
          api.toast((err && err.message) || 'Could not update steering settings');
        }).finally(() => {
          if (lockEl && steerState.engine !== 'none') lockEl.disabled = false;
        });
        steerQueue = run;
        return run;
      };

      if (bandSteer) bandSteer.addEventListener('change', () => {
        const prev = !bandSteer.checked;
        void enqueueSteerSave(
          () => { bandSteer.checked = prev; },
          bandSteer.checked ? 'Band steering turned on' : 'Band steering turned off',
          bandSteer
        );
      });

      if (assistToggle) assistToggle.addEventListener('change', () => {
        if (steerState.engine === 'none') return;
        const prevEnabled = !assistToggle.checked;
        const nextEnabled = assistToggle.checked;
        syncAssistUi(nextEnabled, currentAssistLevel);
        void enqueueSteerSave(
          () => {
            assistToggle.checked = prevEnabled;
            syncAssistUi(prevEnabled, currentAssistLevel);
          },
          nextEnabled ? `Roaming assistant turned on (${currentAssistLevel} dBm)` : 'Roaming assistant turned off',
          assistToggle
        );
      });

      for (const btn of roamAssistBtns) {
        btn.addEventListener('click', () => {
          if (steerState.engine === 'none' || (assistToggle && !assistToggle.checked)) return;
          const prevLevel = currentAssistLevel;
          const chosen = (btn.getAttribute && btn.getAttribute('data-val')) || '-75';
          if (chosen === prevLevel) return;
          syncAssistUi(true, chosen);
          void enqueueSteerSave(
            () => { syncAssistUi(Boolean(assistToggle && assistToggle.checked), prevLevel); },
            `Roaming assistant set to ${chosen} dBm`,
            null
          );
        });
      }

      const refreshBtn = container.querySelector('.mx-refresh');
      if (refreshBtn) refreshBtn.addEventListener('click', () => { void render(true); });

      const leave = container.querySelector('.mx-leave');
      if (leave) leave.addEventListener('click', async () => {
        const activeAdopted = (Array.isArray(nodes) ? nodes : []).filter(
          (x) => !x.self && x.role !== 'controller' && x.mode !== 'monitor'
        );
        const doLeave = async () => {
          leave.disabled = true;
          try { await api.ubus.call('flux.mesh', 'leave', {}); api.toast('Left the mesh'); render(); }
          catch { leave.disabled = false; api.toast('Could not leave the mesh'); }
        };
        if (status.role === 'controller' && activeAdopted.length > 0) {
          let warn = container.querySelector('.mx-leave-warn');
          if (!warn) {
            warn = document.createElement('div');
            warn.className = 'caution mx-leave-warn';
            warn.style.cssText = 'margin:12px 16px;justify-content:space-between;flex-wrap:wrap;gap:10px';
            const list = activeAdopted.map((x) => esc(x.name || x.ip || 'Beacon')).join(', ');
            warn.innerHTML = `
              <span><b>${activeAdopted.length} Adopted AP${activeAdopted.length === 1 ? '' : 's'} still online:</b> ${list}. They will become orphaned and stop receiving Wi-Fi syncs if this Gateway leaves.</span>
              <span style="display:flex;gap:8px">
                <button type="button" class="btn sm mx-leave-cancel">Cancel</button>
                <button type="button" class="btn sm danger mx-leave-confirm">Leave anyway</button>
              </span>`;
            const tbl = container.querySelector('.panel:last-of-type .panel-h');
            if (tbl && tbl.parentNode) tbl.parentNode.insertBefore(warn, tbl.nextSibling);
            warn.querySelector('.mx-leave-cancel')?.addEventListener('click', () => warn?.remove());
            warn.querySelector('.mx-leave-confirm')?.addEventListener('click', () => { warn?.remove(); void doLeave(); });
          }
          return;
        }
        await doLeave();
      });
    }

    let refreshTimer = null;
    render();
    refreshTimer = setInterval(() => {
      if (!alive || (typeof document !== 'undefined' && document.hidden)) return;
      void render(true);
    }, 60000);
    return () => {
      alive = false;
      if (refreshTimer) clearInterval(refreshTimer);
    };
  }
};
