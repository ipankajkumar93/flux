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
    return { engine, usteerSection: secName, dawnVals, bandSteering, roamAssist, wnm: Boolean(info?.wnm) };
  }

  if (engine === 'dawn') {
    const secGlobal = dawnVals.global || {};
    const secA = dawnVals['802_11a'] || {};
    const secG = dawnVals['802_11g'] || {};
    const bandSteering = Number(secA.initial_score || 0) > Number(secG.initial_score || 0);
    const kicking = String(secGlobal.kicking || '0') !== '0';
    const roamAssist = kicking ? normalizeRoamAssist(secA.low_rssi_val ?? secG.low_rssi_val ?? '-80') : 'off';
    return { engine, usteerSection: '', dawnVals, bandSteering, roamAssist, wnm: Boolean(info?.wnm) };
  }

  return { wnm: Boolean(info?.wnm), engine: 'none', usteerSection: '', dawnVals: {}, bandSteering: false, roamAssist: 'off' };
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
      // 802.11v only where hostapd supports it (flux.mesh info.wnm; wpad-basic builds do not),
      // matching what flux.mesh itself writes. Elsewhere remove stale v settings.
      if (state.wnm) {
        if (String(val.ieee80211v || '') !== '1') patch.ieee80211v = '1';
        if (String(val.bss_transition || '') !== '1') patch.bss_transition = '1';
      } else {
        for (const opt of ['ieee80211v', 'bss_transition']) {
          if (val[opt] !== undefined) { await api.ubus.uciDelete('wireless', sec, opt); stagedAny = true; }
        }
      }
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

  if (stagedAny) {
    // wireless (802.11k/v) changes can drop clients: apply with rollback + verified confirm
    // (AGENTS.md §4). Older Flux cores without applyVerified fall back to a plain apply.
    if (typeof api.ubus.applyVerified === 'function') {
      await api.ubus.applyVerified({ configs: [state.engine, 'wireless'] });
    } else {
      await api.ubus.uciApply();
    }
  }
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
    const AUTO_MS = 60000;
    let lastUpdatedAt = 0;
    let busy = 0; // steering/roaming saves or a leave in progress
    let asking = false; // the Leave confirmation popup is open
    let rendering = false;

    // Same section as the core <LuciMap> (styles in app.css). OpenWrt 25.12 menus, verified on 25.12.6.
    const LUCI_ROWS = [
      { what: 'Fast roaming (802.11r/k/v) per Wi-Fi network', luci: 'Network → Wireless → [Radio] → [SSID] → Edit → WLAN roaming', config: '/etc/config/wireless' },
      { what: 'Band Steering & Roaming Assistant (usteer)', luci: 'Network → Usteer (luci-app-usteer)', config: '/etc/config/usteer' },
      { what: 'Mesh role, Gateway, join code & removed routers', luci: 'No LuCI page (Flux only)', config: '/etc/config/flux' },
      { what: 'Mesh discovery (umdns) & steering service', luci: 'System → Startup (umdns / usteer)' }
    ];
    const luciMap = () => `
      <details class="adv" style="max-width:720px;margin-top:16px"><summary>Where to verify in LuCI</summary>
        <div class="advb luci-map">
          <div class="luci-intro">Modifying, adding, or deleting settings on this page updates the following LuCI sections:</div>
          ${LUCI_ROWS.map((r) => `<div class="luci-row"><div class="luci-what">${esc(r.what)}</div><div class="luci-dest"><span class="luci-path">${esc(r.luci)}</span>${r.config ? `<code class="mono luci-cfg">${esc(r.config)}</code>` : ''}</div></div>`).join('')}
        </div>
      </details>`;

    // Same look as the core <AutoRefreshBadge> (.ar-pill classes live in app.css).
    const autoBadge = () => {
      const t = lastUpdatedAt
        ? new Date(lastUpdatedAt).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '';
      const tip = `Auto-refreshes every ${AUTO_MS / 1000}s${t ? ` · Last updated ${t}` : ''}`;
      return `<span class="ar-pill active mx-ar" style="margin-left:auto" title="${esc(tip)}" aria-label="${esc(tip)}"><i class="ar-dot" aria-hidden="true"></i><span class="mx-ar-t" aria-hidden="true" style="font-variant-numeric:tabular-nums">Auto · ${countdownText()}</span></span>`;
    };
    // Same countdown as the core badge: from AUTO_MS down to 0, restarting at each refresh.
    const countdownText = () => {
      const s = lastUpdatedAt ? Math.max(0, Math.ceil((lastUpdatedAt + AUTO_MS - Date.now()) / 1000)) : AUTO_MS / 1000;
      return s <= 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
    };

    // Never swap the card out from under the user: skip a background refresh while they are
    // interacting (focus inside the card, a save running, or the Leave popup open).
    const isInteracting = () => {
      if (busy > 0) return true;
      if (asking) return true;
      const ae = typeof document !== 'undefined' ? document.activeElement : null;
      return Boolean(ae && ae !== document.body && container.contains && container.contains(ae));
    };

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

    const roamHintHtml = (st) => {
      if (!st || typeof st.lan_ap_total !== 'number' || typeof st.lan_ap_enabled !== 'number') return '';
      if (st.lan_ap_total === 0) {
        return '<small class="mx-roam-hint" style="display:block;margin-top:4px;color:var(--warn-text,var(--muted))">No LAN Wi-Fi networks are configured yet.</small>';
      }
      if (st.lan_ap_enabled === 0) {
        return '<small class="mx-roam-hint" style="display:block;margin-top:4px;color:var(--warn-text,var(--muted))">No Wi-Fi network is turned on. Roaming starts when one is. <button type="button" class="link-btn mx-open-wireless">Open Wireless ›</button></small>';
      }
      if (st.roaming && st.roaming_active === false) {
        return '<small class="mx-roam-hint" style="display:block;margin-top:4px;color:var(--warn-text,var(--muted))">Roaming is enabled on a disabled network only. Toggle off and on to apply to active networks.</small>';
      }
      return '';
    };

    const view = (info, status, nodes, steer) => {
      // A Monitored AP keeps its own Wi-Fi: the Gateway only watches it, so it is not part of the
      // mesh. List no mesh routers and offer no "Leave Mesh" here; it leaves the network from Beacons.
      const monitored = status.role === 'agent' && status.mode === 'monitor';
      const n = monitored ? [] : (Array.isArray(nodes) ? nodes : []).filter((x) => x.mode !== 'monitor');
      const rows = n.length ? n.map((x) => {
        const rowCls = x.self ? 'mx-row-self' : x.role === 'controller' ? 'mx-row-main' : '';
        const roleTxt = roleLabel(x.role, x.mode);
        // Same router-kind badge as every core page (app.css .node-badge / lib/fleet.ts nodeBadge).
        const kind = x.role === 'controller' ? 'gw' : x.role === 'agent' ? (x.mode === 'monitor' ? 'mon' : 'adopt') : '';
        const roleHtml = kind ? `<span class="node-badge node-${kind}">${esc(roleTxt)}</span>` : esc(roleTxt);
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

      const inMesh = status.role === 'controller' || (status.role === 'agent' && !monitored);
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
        <div class="panel-h"><h2>Smart Wi-Fi &amp; Roaming</h2><span class="sub" title="${steer.wnm ? '' : 'This router\'s Wi-Fi driver package (wpad-basic) has no 802.11v; install a full wpad build for BSS-transition steering.'}">${steer.wnm ? '802.11r / k / v' : '802.11r / k (no 802.11v on this wpad)'}${engLabel}</span></div>
        <div class="panel-b">
          <div class="form-row">
            <div class="lbl">Seamless roaming
              <small>Hand devices between routers automatically</small>
              <span class="mx-roam-hint-wrap">${roamHintHtml(status)}</span></div>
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

      ${monitored ? `
      <div class="panel" style="max-width:720px">
        <div class="panel-h"><h2>Not part of Mesh Wi-Fi</h2></div>
        <div class="panel-b">
          <p style="margin:0 0 6px"><b>This router is a Monitored AP.</b></p>
          <p class="hint" style="margin:0 0 14px">The Gateway only watches it: it keeps its own Wi-Fi names and settings, so it is not part of the mesh. To leave the Gateway's network, use Beacons on this router or on the Gateway.</p>
          <button class="btn primary mx-open-beacons" type="button">Open Beacons ›</button>
        </div>
      </div>` : `
      <div class="panel" style="max-width:720px">
        <div class="panel-h">
          <h2>Routers in this mesh <span class="cnt-pill">${n.length || 1}</span></h2>
          ${autoBadge()}
          <button class="btn sm mx-refresh" type="button" style="min-width:auto;height:30px;padding:0 10px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 11-2.64-6.36"/><path d="M21 3v6h-6"/></svg> Refresh</button>
          ${inMesh ? '<button class="btn sm danger mx-leave" type="button" style="min-width:auto;height:30px;padding:0 12px">Leave Mesh</button>' : ''}
        </div>
        <div style="overflow-x:auto"><table class="clients">
          <thead><tr><th>Router</th><th>Role</th><th>Link</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>`}`;
    };

    const setHTML = (html) => { if (alive) container.innerHTML = html; };

    async function render(forceRefresh = false, background = false) {
      if (rendering) return;
      rendering = true;
      const badge = background && container.querySelector ? container.querySelector('.mx-ar') : null;
      if (badge && badge.classList) badge.classList.add('syncing');
      if (!background) setHTML(loading(forceRefresh ? 'Refreshing mesh routers…' : 'Checking mesh status…'));
      try {
        await renderInner(forceRefresh, background);
      } finally {
        rendering = false;
        if (badge && badge.classList) badge.classList.remove('syncing');
      }
    }

    async function renderInner(forceRefresh, background) {
      let info, status, nodes, steerState;
      try {
        status = await api.ubus.call('flux.mesh', 'status', {});
      } catch (e) {
        if (!background) setHTML(notInstalled());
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
      // The user started interacting while we were fetching: keep their screen, try next cycle.
      if (background && isInteracting()) return;

      lastUpdatedAt = Date.now();
      setHTML(view(info, status || {}, nodes || [], steerState) + luciMap());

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

      const bindOpenWireless = () => {
        const ow = container.querySelector('.mx-open-wireless');
        if (ow) ow.addEventListener('click', () => {
          if (typeof api.navigate === 'function') api.navigate('wireless');
          else location.hash = 'wireless';
        });
      };
      bindOpenWireless();

      if (roam) roam.addEventListener('change', async () => {
        const wanted = roam.checked;
        roam.disabled = true;
        busy++;
        try {
          await api.ubus.call('flux.mesh', 'set_roaming', { enable: wanted });
          const fresh = await api.ubus.call('flux.mesh', 'status', {}).catch(() => null);
          if (fresh && typeof fresh.roaming === 'boolean') roam.checked = fresh.roaming;
          const hintWrap = container.querySelector('.mx-roam-hint-wrap');
          if (hintWrap && fresh) {
            hintWrap.innerHTML = roamHintHtml(fresh);
            bindOpenWireless();
          }
          api.toast(roam.checked ? 'Seamless roaming turned on' : 'Seamless roaming turned off');
        } catch {
          roam.checked = !wanted;
          api.toast('Could not change roaming');
        } finally {
          busy = Math.max(0, busy - 1);
          roam.disabled = false;
        }
      });

      const enqueueSteerSave = (revertFn, okMsg, lockEl) => {
        if (lockEl) lockEl.disabled = true;
        busy++;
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
          busy = Math.max(0, busy - 1);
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

      const openBeacons = container.querySelector('.mx-open-beacons');
      if (openBeacons) openBeacons.addEventListener('click', () => { location.hash = 'beacons'; });

      const refreshBtn = container.querySelector('.mx-refresh');
      if (refreshBtn) refreshBtn.addEventListener('click', () => { void render(true); });

      const leave = container.querySelector('.mx-leave');
      if (leave) leave.addEventListener('click', async () => {
        const activeAdopted = (Array.isArray(nodes) ? nodes : []).filter(
          (x) => !x.self && x.role !== 'controller' && x.mode !== 'monitor'
        );
        const L = api.copy && api.copy.leaveNetwork;
        // `restore`: same choice as the Leave dialog on Beacons (go back to the pre-Adopt backup).
        const doLeave = async (restore) => {
          leave.disabled = true;
          busy++;
          try {
            const r = await api.ubus.call('flux.mesh', 'leave', { restore_snapshot: restore });
            const done = status.role === 'agent' && L ? L.left(restore) : restore ? 'Left the mesh and restored pre-Adopt settings.' : 'Left the mesh';
            api.toast(`${done}${r && r.note ? ' ' + r.note : ''}`);
            busy--; render();
          }
          catch { busy = Math.max(0, busy - 1); leave.disabled = false; api.toast(status.role === 'agent' ? 'Could not leave the network' : 'Could not leave the mesh'); }
        };
        // Every leave states its consequence first (AGENTS.md §6), in the same popup as Beacons.
        const gwOrphans = status.role === 'controller' && activeAdopted.length > 0;
        const canRestore = status.role === 'agent' && status.mode !== 'monitor' && Boolean(info && info.snapshot_available);
        const list = activeAdopted.map((x) => x.name || x.ip || 'Beacon').join(', ');
        const opts = status.role === 'agent' && L
          ? {
              title: L.title,
              confirmLabel: L.confirmLabel,
              paragraphs: [L.adopted(status.gateway_ip || '192.168.1.1'), L.limitsNote],
              checkbox: canRestore ? L.restoreLabel : '',
              checkboxHint: canRestore ? L.restoreHint : ''
            }
          : {
              title: 'Leave the mesh?',
              confirmLabel: gwOrphans ? 'Leave anyway' : 'Leave mesh',
              paragraphs: gwOrphans
                ? [`${activeAdopted.length} Adopted AP${activeAdopted.length === 1 ? '' : 's'} still online: ${list}. They will become orphaned and stop receiving Wi-Fi syncs if this Gateway leaves.`]
                : ['Fast roaming between routers is turned off on this router.']
            };
        if (typeof api.ask !== 'function') { api.toast('Update Flux to leave from this page, or use Beacons.'); return; }
        asking = true;
        let res;
        try { res = await api.ask({ ...opts, danger: true }); } finally { asking = false; }
        if (res && res.confirmed) void doLeave(Boolean(res.checked));
      });
    }

    let refreshTimer = null;
    render();
    refreshTimer = setInterval(() => {
      if (!alive || (typeof document !== 'undefined' && document.hidden)) return;
      if (isInteracting()) return;
      void render(true, true);
    }, AUTO_MS);
    // Tick the badge text only (no re-render): cheap and does not disturb the user.
    const countdownTimer = setInterval(() => {
      const el = container.querySelector('.mx-ar-t');
      if (el) el.textContent = `Auto · ${countdownText()}`;
    }, 1000);
    return () => {
      alive = false;
      if (refreshTimer) clearInterval(refreshTimer);
      clearInterval(countdownTimer);
    };
  }
};
