// Flux Mesh Wi-Fi — drives `flux.mesh` rpcd helper and `usteer` / `dawn` roaming & steering.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/**
 * Roaming knobs (AUDIT/PLAN-MESH-ROAMING.md, user-approved 2026-12-24): 3 presets + Custom each.
 * usteer semantics verified from openwrt/usteer (policy.c, band_steering.c): negative *_snr values are dBm;
 * signal_diff_threshold 0 = no signal-based move; band_steering_min_snr gates on the client's 2.4 GHz signal
 * (steered only at or above it), band_steering_interval 0 = off; aggressiveness 0 none, 1 BSS-transition
 * request only, 2 + disassociation-imminent and a disconnect after roam_kick_delay, 3-4 + a countdown.
 */
export const KNOBS = {
  diff: { presets: [5, 8, 12], def: 8, min: 3, max: 30, unit: 'dB' },
  band: { presets: [-70, -65, -60], def: -65, min: -85, max: -40, unit: 'dBm' },
  assist: { presets: [-80, -75, -70], def: -75, min: -90, max: -55, unit: 'dBm' },
  aggr: { presets: [1, 2, 3], def: 1, min: 0, max: 4, unit: '', names: { 0: 'Never', 1: 'Ask only', 2: 'Ask, then insist', 3: 'Firm', 4: 'Firm' } }
};
/** usteer's build default when `aggressiveness` is unset (usteer get_config on 25.12.7). */
const USTEER_AGGR_DEFAULT = 3;

/** Every Mesh card shares one width (widened from 720px for the roaming controls, user 2026-12-24). */
const CARD_W = '960px';

/** A whole number as written in UCI, or null. */
/** Options removed (back to usteer's default) when Band Steering is on. */
export const USTEER_UNSET_WHEN_BAND_ON = ['band_steering_interval'];

const intOrNull = (raw) => {
  const s = String(raw == null ? '' : raw).trim();
  return /^-?\d{1,4}$/.test(s) ? Number(s) : null;
};

/** A value the user typed for a knob: a whole number inside the Custom range, else null. */
export const parseKnob = (key, raw) => {
  const k = KNOBS[key];
  const n = intOrNull(raw);
  return k && n != null && n >= k.min && n <= k.max ? n : null;
};

export const knobLabel = (key, n) => {
  const k = KNOBS[key];
  if (k.names) return k.names[n] ?? String(n);
  return `${n} ${k.unit}`;
};

/**
 * usteer's `min_snr` is never used: it disconnects and refuses every device below the limit, also where no router is
 * closer, so a phone in a far corner is thrown out again and again (HW-163). The two roam_* limits only ask it to move
 * to a router that hears it better.
 */
const usteerThresholds = (level) => {
  const v = intOrNull(level);
  const on = level !== 'off' && v != null && v < 0;
  return {
    roam_scan_snr: on ? String(v + 10) : '0',
    roam_trigger_snr: on ? String(v + 5) : '0',
    min_snr: '0',
    min_snr_kick_delay: '0'
  };
};

/** The Roaming assistant level saved in the usteer section: 5 below roam_trigger_snr, or min_snr as Flux wrote it before. */
const assistLevelOf = (sec) => {
  const min = intOrNull(sec.min_snr);
  const trigger = intOrNull(sec.roam_trigger_snr);
  return min != null && min < 0 ? min : trigger != null && trigger < 0 ? trigger - 5 : 0;
};

/** Saved Roaming assistant level, exact ('off' or e.g. '-72'): never rounded to a preset. */
const normalizeRoamAssist = (raw) => {
  const n = intOrNull(raw);
  return n == null || n >= 0 ? 'off' : String(n);
};

/** usteer section -> the tuning shown on the page (exact saved values; unset ones at their defaults). */
export const tuningFromUsteer = (sec) => {
  const diff = intOrNull(sec.signal_diff_threshold);
  const band = intOrNull(sec.band_steering_min_snr);
  const aggr = intOrNull(sec.aggressiveness);
  return {
    diff: diff != null && diff > 0 ? diff : KNOBS.diff.def,
    band: band != null && band < 0 ? band : KNOBS.band.def,
    aggr: aggr != null && aggr >= 0 && aggr <= 4 ? aggr : USTEER_AGGR_DEFAULT
  };
};

/**
 * The usteer options for a page state. Off removes the effect (0); the 5 GHz level is kept for next time.
 * Band Steering on runs usteer's own 30 s check: `band_steering_interval` is removed then (USTEER_UNSET), never
 * written at its default. `aggressiveness` is always written: usteer's default (3) is not Flux's (1).
 */
export const usteerValues = (next) => {
  const t = next.tune || {};
  const diff = parseKnob('diff', t.diff) ?? KNOBS.diff.def;
  const band = parseKnob('band', t.band) ?? KNOBS.band.def;
  const aggr = parseKnob('aggr', t.aggr) ?? KNOBS.aggr.def;
  return {
    network: 'lan',
    signal_diff_threshold: next.roamingOn ? String(diff) : '0',
    aggressiveness: String(aggr),
    band_steering_min_snr: String(band),
    // Never refuse a device that wants in: one that knows a single access point would stay out for good (HW-156).
    // It is moved once it is connected.
    assoc_steering: '0',
    ...(next.bandSteering
      ? {
          load_balancing_threshold: '1',
          band_steering_threshold: '5'
        }
      : {
          load_balancing_threshold: '0',
          band_steering_threshold: '0',
          band_steering_interval: '0'
        }),
    ...usteerThresholds(next.roamAssist)
  };
};

/** An Adopted AP (not Monitored): its roaming & steering come from the Gateway (HIL HW-5). */
const isManagedAp = (status) => Boolean(status) && status.role === 'agent' && status.mode !== 'monitor';

/**
 * On the Gateway, push a roaming/steering change to the Adopted APs like a Main Wi-Fi change
 * (core API `mesh.syncAdopted`, feature-detected for older cores). It reports its own result.
 */
async function syncAdoptedAps(api, status) {
  if (!status || status.role !== 'controller') return;
  if (api.mesh && typeof api.mesh.syncAdopted === 'function') await api.mesh.syncAdopted().catch(() => {});
}

const lanApIfacesFromWireless = (cfg) => {
  const out = [];
  for (const [sec, val] of Object.entries(cfg || {})) {
    if (!val || val['.type'] !== 'wifi-iface' || sec.startsWith('flux_bh_')) continue; // not the links between routers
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

  // HW-170: trust explicit boolean info.usteer / info.dawn so leftover /etc/config/usteer after removal never looks installed.
  const hasUsteer = typeof info?.usteer === 'boolean'
    ? info.usteer
    : Boolean(info?.engine === 'usteer' || rcList?.usteer || usteerEntry);
  const hasDawn = typeof info?.dawn === 'boolean'
    ? info.dawn
    : Boolean(info?.engine === 'dawn' || rcList?.dawn || dawnMetrics.length > 0);
  const engine = hasUsteer ? 'usteer' : hasDawn ? 'dawn' : 'none';

  if (engine === 'usteer') {
    const secName = usteerEntry ? usteerEntry[0] : '';
    const sec = (usteerEntry ? usteerEntry[1] : {}) || {};
    // band_steering_interval 0 turns usteer's band steering off (unset = its 30 s default).
    const bandSteering = Number(sec.load_balancing_threshold || 0) > 0 && Number(sec.band_steering_threshold || 0) > 0 &&
      intOrNull(sec.band_steering_interval) !== 0;
    const roamAssist = normalizeRoamAssist(assistLevelOf(sec));
    return { engine, usteerSection: secName, usteerRaw: { ...sec }, dawnVals, bandSteering, roamAssist, tune: tuningFromUsteer(sec), wnm: Boolean(info?.wnm) };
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
    const vals = usteerValues(next);
    if (state.usteerSection) {
      await api.ubus.uciSet('usteer', state.usteerSection, vals);
      if (next.bandSteering) {
        for (const opt of USTEER_UNSET_WHEN_BAND_ON) {
          if (state.usteerRaw && state.usteerRaw[opt] !== undefined) await api.ubus.uciDelete('usteer', state.usteerSection, opt);
        }
      }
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
  id: 'mesh-wi-fi',
  title: 'Mesh Wi-Fi',
  group: 'Network',
  icon: 'i-mesh',
  order: 5,
  commands: [{ label: 'Open Mesh Wi-Fi', run: () => { location.hash = 'wi-fi-mesh/mesh-wi-fi'; } }],

  mount(container, api) {
    let alive = true;
    const AUTO_MS = 60000;
    let lastUpdatedAt = 0;
    let busy = 0; // steering/roaming saves or a leave in progress
    let asking = false; // the Leave confirmation popup is open
    let rendering = false;
    // Roaming health (U-ROAM-HEALTH): last result, kept across background refreshes (checked on open, Refresh, after a fix).
    let health = null; // { gatewayIp, peers, findings } | null
    let healthState = 'idle'; // idle | loading | ready | error
    let healthErr = '';
    let fixing = false;

    // Same section as the core <LuciMap> (styles in app.css). OpenWrt 25.12 menus, verified on 25.12.6.
    const LUCI_ROWS = [
      { what: 'Fast roaming (802.11r/k/v) per Wi-Fi network', luci: 'Network → Wireless → [Radio] → [SSID] → Edit → WLAN roaming', config: '/etc/config/wireless' },
      { what: 'Band Steering & Roaming Assistant (usteer)', luci: 'Network → Usteer (luci-app-usteer)', config: '/etc/config/usteer' },
      { what: 'Mesh role, Gateway, join code & removed routers', luci: 'No LuCI page (Flux only)', config: '/etc/config/flux' },
      { what: 'Mesh discovery (umdns) & steering service', luci: 'System → Startup (umdns / usteer)' }
    ];
    const luciMap = () => `
      <details class="adv" style="max-width:${CARD_W};margin-top:16px"><summary>Where to verify in LuCI</summary>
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
      <div class="page-head"><div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>
      <div class="panel" style="max-width:${CARD_W}"><div class="panel-b">
        <p style="margin:0 0 6px"><b>Mesh isn't set up on this router yet.</b></p>
        <p class="hint" style="margin:0 0 10px">Install Flux with the <span class="mono">flux-mesh</span> package to enable it. It adds seamless roaming
          (<span class="mono">usteer</span>) and mesh discovery (<span class="mono">umdns</span>), and a small helper this screen talks to.</p>
        <p class="hint" style="margin:0">On each router in your mesh: <span class="mono">apk add flux-full flux-mesh</span>, then reopen this screen.</p>
      </div></div>`;

    /** The look of Flux's own "Loading…". */
    const loadingWords = (msg) => `<span class="loading-words"><span class="spin u-border-color-line u-border-top-color-accent" aria-hidden="true"></span>${esc(msg)}</span>`;
    const loading = (msg) => `
      <div class="page-head"><div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>
      ${api.showLoading ? '' : `<div class="loading-box" role="status" aria-busy="true">${loadingWords(msg)}</div>`}`;

    /**
     * Shared preset + Custom control (same segmented style as the Roaming assistant). `enabled` follows the
     * parent toggle; `editable` is false without usteer or on an Adopted AP (set on the Gateway).
     */
    const knobHtml = (key, value, { enabled, editable, caption, aria }) => {
      const k = KNOBS[key];
      const isPreset = k.presets.includes(value);
      const dis = !editable || !enabled ? 'disabled' : '';
      const optCls = key === 'assist' ? 'mx-roamassist-opt mx-knob-opt' : 'mx-knob-opt';
      const segCls = key === 'assist' ? `seg seg-inline mx-roamassist mx-assist-row${enabled ? '' : ' off'}` : `seg seg-inline mx-knob-seg${enabled ? '' : ' off'}`;
      const btns = k.presets.map((n) => {
        const on = isPreset && value === n;
        return `<button type="button" class="${optCls}${on ? ' active' : ''}" data-knob="${key}" data-val="${n}" aria-pressed="${on}" ${dis}>${esc(knobLabel(key, n))}</button>`;
      }).join('');
      const custom = `<button type="button" class="mx-knob-custom${isPreset ? '' : ' active'}" data-knob="${key}" aria-pressed="${!isPreset}" aria-expanded="${!isPreset}" ${dis}>${isPreset ? 'Custom' : esc(`Custom: ${knobLabel(key, value)}`)}</button>`;
      const range = `${k.min} to ${k.max}${k.unit ? ` ${k.unit}` : ''}`;
      return `
        <div class="mx-knob" data-knob="${key}" style="display:flex;flex-direction:column;gap:14px;min-width:0;transition:opacity .15s;${enabled ? '' : 'opacity:.55'}">
          <small class="mx-knob-cap" style="color:var(--muted);margin-bottom:-6px">${esc(caption)}</small>
          <div class="${segCls}" role="group" aria-label="${esc(aria)}">${btns}${custom}</div>
          <div class="mx-knob-in" data-knob="${key}" style="display:${isPreset ? 'none' : 'flex'};align-items:center;gap:8px;flex-wrap:wrap">
            <input type="number" class="mx-knob-num" data-knob="${key}" inputmode="numeric" step="1" min="${k.min}" max="${k.max}" value="${esc(value)}" aria-label="${esc(`${aria}: custom value, ${range}`)}" style="width:96px" ${dis}/>
            ${k.unit ? `<span class="mx-knob-unit" aria-hidden="true">${esc(k.unit)}</span>` : ''}
            <button type="button" class="btn sm primary mx-knob-set" data-knob="${key}" ${dis}>Set</button>
            <small class="mx-knob-range" style="color:var(--muted)">${esc(range)}</small>
          </div>
          <small class="mx-knob-err" data-knob="${key}" role="alert" hidden style="color:var(--bad-text,var(--bad))"></small>
        </div>`;
    };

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
        return '<small class="mx-roam-hint" style="display:block;margin-top:4px;color:var(--warn-text,var(--muted))">Seamless roaming is set only on Wi-Fi networks that are turned off. Turn it off and on again to apply it to the networks in use.</small>';
      }
      return '';
    };

    const REFRESH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11A8.7 8.7 0 005.3 6.3L3.5 8.2M3.5 3.5v4.7h4.7M3.5 13a8.7 8.7 0 0015.2 4.7l1.8-1.9M20.5 20.5v-4.7h-4.7"/></svg>';
    const healthCard = () => {
      if (healthState === 'idle' || (healthState === 'ready' && (!health || !health.peers))) return '';
      const f = health && Array.isArray(health.findings) ? health.findings : [];
      const fixable = f.filter((x) => x.fixable);
      const chip = healthState === 'loading'
        ? '<span class="statechip" style="background:var(--line);color:var(--muted)">Checking…</span>'
        : healthState === 'error'
          ? '<span class="statechip st-sched">Not checked</span>'
          : f.length
            ? `<span class="statechip st-sched">${f.length} to check</span>`
            : '<span class="statechip st-ok">All good</span>';
      const dis = fixing || healthState === 'loading' ? ' disabled' : '';
      let body;
      if (healthState === 'loading' && !health) body = loadingWords('Checking roaming between your routers…');
      else if (healthState === 'error') body = `<p class="hint" style="margin:0" role="alert">Could not check roaming: ${esc(healthErr)}</p>`;
      else if (!f.length) {
        const p = health.peers;
        body = `<p style="margin:0">Every check passes: Fast roaming (802.11r) with 802.11k/v on every main Wi-Fi network, one fast roaming group, fixed router addresses, and usteer running on the LAN and hearing ${p === 1 ? 'the Adopted AP' : `all ${p} Adopted APs`}.</p>`;
      } else {
        body = `<ul class="mx-health-list" style="list-style:none;margin:0;padding:0;display:grid;gap:14px">${f.map((x) => `
          <li class="mx-health-item" style="display:flex;gap:16px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap">
            <div style="flex:1 1 280px;min-width:0"><b>${esc(x.title)}</b><small style="display:block;color:var(--muted);margin-top:3px">${esc(x.description)}</small></div>
            ${x.fixable ? `<button type="button" class="btn sm mx-health-fix" data-id="${esc(x.id)}" title="${esc(x.fixLabel || 'Fix')}" aria-label="${esc(`${x.fixLabel || 'Fix'}: ${x.title}`)}" style="min-width:auto;height:30px;padding:0 14px"${dis}>Fix</button>` : ''}
          </li>`).join('')}</ul>`;
      }
      return `
      <div class="panel mx-health" style="max-width:${CARD_W};margin-bottom:16px" aria-busy="${healthState === 'loading' || fixing}">
        <div class="panel-h">
          <h2>Roaming health</h2>${chip}
          ${autoBadge()}
          <span style="display:flex;gap:8px">
            ${fixable.length > 1 ? `<button class="btn sm good mx-health-fixall" type="button" style="min-width:auto;height:30px;padding:0 12px"${dis}>Fix all</button>` : ''}
            <button class="btn sm mx-health-refresh" type="button" style="min-width:auto;height:30px;padding:0 10px"${dis}>${REFRESH_SVG} Refresh</button>
          </span>
        </div>
        <div class="panel-b">${body}</div>
      </div>`;
    };
    const paintHealth = () => {
      const slot = container.querySelector ? container.querySelector('.mx-health-slot') : null;
      if (slot) slot.innerHTML = healthCard();
    };
    // background (the 60 s auto-check): the last result stays on screen; repainted only when the answer is in.
    async function checkHealth(background = false) {
      if (!api.mesh || typeof api.mesh.roamingHealth !== 'function') return;
      if (background && (fixing || healthState === 'loading')) return;
      if (!background || healthState !== 'ready') { healthState = 'loading'; paintHealth(); }
      try {
        health = await api.mesh.roamingHealth();
        healthState = 'ready';
      } catch (e) {
        healthErr = (e && e.message) || 'no answer';
        healthState = 'error';
      }
      if (alive) paintHealth();
    }
    async function fixHealth(ids) {
      if (!health || fixing || typeof api.mesh.fixRoaming !== 'function') return;
      const pick = health.findings.filter((x) => x.fixable && (!ids || ids.includes(x.id)));
      if (!pick.length) return;
      if (typeof api.ask === 'function') {
        asking = true;
        let res;
        try {
          res = await api.ask({
            title: pick.length === 1 ? 'Fix this roaming setting?' : `Fix ${pick.length} roaming settings?`,
            confirmLabel: 'Fix',
            paragraphs: [
              pick.map((x) => x.fixLabel || x.title).join(' · '),
              'Wi-Fi restarts for a few seconds on this router, then on the Adopted APs. If this router stops answering, the change is undone by itself.'
            ]
          });
        } finally { asking = false; }
        if (!res || !res.confirmed) return;
      }
      fixing = true;
      busy++;
      paintHealth();
      try {
        const r = await api.mesh.fixRoaming(health, pick.map((x) => x.id));
        const failed = r && Array.isArray(r.failed) ? r.failed : [];
        if (failed.length) api.toast(`Roaming fix failed: ${failed[0].error}`);
        else {
          const out = r && Array.isArray(r.outOfSyncIps) ? r.outOfSyncIps.length : 0;
          api.toast(`Roaming fixed${r && r.syncedAdoptedCount ? `, synced to ${r.syncedAdoptedCount} Adopted AP${r.syncedAdoptedCount === 1 ? '' : 's'}` : ''}${out ? `. ${out} Out of sync (open Beacons to sync)` : ''}.`);
        }
      } catch (e) {
        api.toast(`Roaming fix failed: ${(e && e.message) || 'no answer'}`);
      } finally {
        fixing = false;
        busy--;
      }
      // usteer needs a moment to hear the other routers again after a restart.
      if (alive) await checkHealth();
    }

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
      // HIL HW-5: an Adopted AP takes roaming & steering from the Gateway (synced with its Wi-Fi).
      const managed = isManagedAp(status);
      const lockAttr = managed ? 'disabled' : '';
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
      const assistLevel = assistEnabled ? Number(steer.roamAssist) : KNOBS.assist.def;
      const usteer = steer.engine === 'usteer';
      const tune = steer.tune || { diff: KNOBS.diff.def, band: KNOBS.band.def, aggr: KNOBS.aggr.def };
      const editable = steer.engine !== 'none' && !managed;
      const anyOn = Boolean(status.roaming) || steer.bandSteering || assistEnabled;

      return `
      <style>
        .mx-panel{container-type:inline-size}
        .mx-ctl{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:12px 56px;padding-left:32px}
        /* No toggle in this row (How firmly): line its knob up with the knobs after the toggles above. */
        .mx-ctl.mx-ctl-notoggle{grid-template-columns:minmax(0,1fr);padding-left:calc(32px + 46px + 56px)}
        /* A narrow card: label above; toggle and its choices side by side below it. */
        @container (max-width:820px){
          .mx-panel .form-row{grid-template-columns:minmax(0,1fr);gap:12px}
          .mx-ctl{padding-left:0;column-gap:32px}
          .mx-ctl.mx-ctl-notoggle{padding-left:calc(46px + 32px)}
        }
        @container (max-width:460px){.mx-ctl{grid-template-columns:minmax(0,1fr)}.mx-ctl.mx-ctl-notoggle{padding-left:0}}
        @media (max-width:480px){.mx-knob .seg-inline button{padding:7px 9px;font-size:13px}}
      </style>
      <div class="page-head"><div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>

      <div class="tiles" style="grid-template-columns:repeat(3,1fr);max-width:${CARD_W};margin:0 auto 18px">
        <div class="tile"><div class="k">This router</div><div class="v" style="font-size:16px;margin-top:11px">${esc(roleLabel(status.role, status.mode))}</div></div>
        <div class="tile"><div class="k">Backhaul</div><div class="v" style="font-size:16px;margin-top:11px">${esc(status.backhaul || 'wired')}</div></div>
        <div class="tile"><div class="k">Routers</div><div class="v">${n.length || 1}</div></div>
      </div>

      <!-- Roaming health first (user, 2026-12-24): problems show before the settings. -->
      ${status.role === 'agent' ? '' : `<div class="mx-health-slot">${healthCard()}</div>`}
      <div class="panel mx-panel" style="max-width:${CARD_W};margin-bottom:16px">
        <div class="panel-h"><h2>Smart Wi-Fi &amp; Roaming</h2><span class="sub" title="${steer.wnm ? '' : 'This router\'s Wi-Fi driver package (wpad-basic) has no 802.11v; install a full wpad build for BSS-transition steering.'}">${steer.wnm ? '802.11r / k / v' : '802.11r / k (no 802.11v on this wpad)'}${engLabel}</span></div>
        <div class="panel-b">
          <div class="form-row">
            <div class="lbl">Seamless roaming
              <small>Hand devices between routers automatically. Turns on Fast roaming (802.11r) for all main Wi-Fi networks, plus 802.11k/v and steering.</small>
              <span class="mx-roam-hint-wrap">${roamHintHtml(status)}</span></div>
            <div class="ctl mx-ctl"><label class="toggle"><input type="checkbox" class="mx-roam" ${status.roaming ? 'checked' : ''} ${lockAttr} aria-label="Seamless roaming"/>
              <span class="track"></span><span class="knob"></span></label>
              ${usteer ? knobHtml('diff', tune.diff, { enabled: Boolean(status.roaming), editable, caption: 'Move to another router when it is stronger by', aria: 'Move when another router is stronger by' }) : ''}</div>
          </div>
          <div class="form-row">
            <div class="lbl">Band Steering
              <small>Nudge devices that support both bands to 5 GHz, which is faster and less crowded.</small></div>
            <div class="ctl mx-ctl"><label class="toggle"><input type="checkbox" class="mx-bandsteer" ${steer.bandSteering ? 'checked' : ''} ${steer.engine === 'none' || managed ? 'disabled' : ''} aria-label="Band Steering"/>
              <span class="track"></span><span class="knob"></span></label>
              ${usteer ? knobHtml('band', tune.band, { enabled: steer.bandSteering, editable, caption: 'Steer to 5 GHz when the 2.4 GHz signal is at least', aria: 'Steer to 5 GHz when the 2.4 GHz signal is at least' }) : ''}</div>
          </div>
          <div class="form-row"${usteer ? '' : ' style="border:0"'}>
            <div class="lbl">Roaming assistant
              <small>Helps devices that hold on to a far router: they are asked to move to a closer one. No device is disconnected only because its signal is weak.</small></div>
            <div class="ctl mx-ctl">
              <label class="toggle"><input type="checkbox" class="mx-roamassist-toggle" ${assistEnabled ? 'checked' : ''} ${steer.engine === 'none' || managed ? 'disabled' : ''} aria-label="Roaming assistant"/>
                <span class="track"></span><span class="knob"></span></label>
              ${knobHtml('assist', assistLevel, { enabled: assistEnabled, editable, caption: 'Ask devices to move when their signal drops below', aria: 'Ask devices to move when their signal drops below' })}
            </div>
          </div>
          ${usteer ? `
          <div class="form-row mx-aggr-row" style="border:0">
            <div class="lbl">How firmly to move devices
              <small class="mx-aggr-help" style="display:flex;flex-direction:column;gap:4px">
                <span><b>Ask only:</b> the router suggests a better one and the device decides.</span>
                <span><b>Ask, then insist:</b> a device that ignores it is disconnected after 10 seconds.</span>
                <span><b>Firm:</b> like Ask, then insist, with a countdown on the request.</span>
              </small></div>
            <div class="ctl mx-ctl mx-ctl-notoggle">
              ${knobHtml('aggr', tune.aggr, { enabled: anyOn, editable, caption: 'Applies to Seamless roaming, Band Steering and Roaming assistant', aria: 'How firmly to move devices' })}
            </div>
          </div>` : ''}
          ${managed ? `<div class="hint mx-managed-hint" style="margin-top:8px">Set on the Gateway (<span class="mono">${esc(status.gateway_ip || '')}</span>) and synced to this access point with its Wi-Fi.</div>` : ''}${steerTip}
        </div>
      </div>

      ${status.role === 'controller' ? '<div class="mx-backhaul-slot"></div>' : ''}
      ${monitored ? `
      <div class="panel" style="max-width:${CARD_W}">
        <div class="panel-h"><h2>Not part of Mesh Wi-Fi</h2></div>
        <div class="panel-b">
          <p style="margin:0 0 6px"><b>This router is a Monitored AP.</b></p>
          <p class="hint" style="margin:0 0 14px">The Gateway only watches it: it keeps its own Wi-Fi names and settings, so it is not part of the mesh. To leave the Gateway's network, use Beacons on this router or on the Gateway.</p>
          <button class="btn primary mx-open-beacons" type="button">Open Beacons ›</button>
        </div>
      </div>` : `
      <div class="panel" style="max-width:${CARD_W}">
        <div class="panel-h">
          <h2>Routers in this mesh <span class="cnt-pill">${n.length || 1}</span></h2>
          ${autoBadge()}
          <button class="btn sm mx-refresh" type="button" style="min-width:auto;height:30px;padding:0 10px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11A8.7 8.7 0 005.3 6.3L3.5 8.2M3.5 3.5v4.7h4.7M3.5 13a8.7 8.7 0 0015.2 4.7l1.8-1.9M20.5 20.5v-4.7h-4.7"/></svg> Refresh</button>
          ${inMesh ? '<button class="btn sm danger mx-leave" type="button" style="min-width:auto;height:30px;padding:0 12px"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/></svg> Leave Mesh</button>' : ''}
        </div>
        <div style="overflow-x:auto"><table class="clients">
          <thead><tr><th>Router</th><th>Role</th><th>Link</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>`}`;
    };

    // Flux's own card. Flux keeps it alive and moves it into the slot of each new rendering, so a setup that
    // runs in it is not lost when this page refreshes itself.
    const placeBackhaul = () => {
      const slot = container.querySelector ? container.querySelector('.mx-backhaul-slot') : null;
      if (slot && api.mesh && typeof api.mesh.placeBackhaul === 'function') api.mesh.placeBackhaul(slot);
    };
    /** Ends Flux's "Loading…", after the real content took its place (then it knows the size for the next time). */
    let loadingDone = null;
    const setHTML = (html) => {
      if (!alive) return;
      container.innerHTML = html;
      if (loadingDone) loadingDone();
      loadingDone = null;
      placeBackhaul();
    };
    const showLoading = (msg) => {
      setHTML(loading(msg));
      if (alive && api.showLoading) loadingDone = api.showLoading(container, 'mesh', msg);
    };

    async function render(forceRefresh = false, background = false) {
      if (rendering) return;
      rendering = true;
      const badge = background && container.querySelector ? container.querySelector('.mx-ar') : null;
      if (badge && badge.classList) badge.classList.add('syncing');
      if (!background) showLoading(forceRefresh ? 'Refreshing mesh routers…' : 'Checking mesh status…');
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
      // Roaming health: on the Gateway only; checked on open and on Refresh, otherwise the last result is shown.
      // Roaming health: checked on open, on Refresh, and with every 60 s auto-refresh (background = no flicker).
      if ((status || {}).role !== 'agent') void checkHealth(background && healthState !== 'idle');

      const roam = container.querySelector('.mx-roam');
      const bandSteer = container.querySelector('.mx-bandsteer');
      const assistToggle = container.querySelector('.mx-roamassist-toggle');
      const assistRow = container.querySelector('.mx-assist-row');
      const roamAssistBtns = typeof container.querySelectorAll === 'function'
        ? Array.from(container.querySelectorAll('.mx-roamassist-opt'))
        : [];
      let currentAssistLevel = steerState.roamAssist !== 'off' ? steerState.roamAssist : String(KNOBS.assist.def);
      let steerQueue = Promise.resolve();
      // The diff / 5 GHz / firmness values on screen (saved values until the user picks another one).
      const tuneCur = { ...(steerState.tune || { diff: KNOBS.diff.def, band: KNOBS.band.def, aggr: KNOBS.aggr.def }) };
      const customOpen = { diff: false, band: false, assist: false, aggr: false };
      const qsa = (sel) => (typeof container.querySelectorAll === 'function' ? Array.from(container.querySelectorAll(sel)) : []);
      const knobEnabled = (key) => {
        const r = Boolean(roam && roam.checked);
        const b = Boolean(bandSteer && bandSteer.checked);
        const a = Boolean(assistToggle && assistToggle.checked);
        return key === 'diff' ? r : key === 'band' ? b : key === 'assist' ? a : (r || b || a);
      };
      const knobValueOf = (key) => (key === 'assist' ? Number(currentAssistLevel) : tuneCur[key]);
      const showKnobErr = (key, msg) => {
        const el = container.querySelector(`.mx-knob-err[data-knob="${key}"]`);
        if (!el) return;
        el.textContent = msg;
        el.hidden = !msg;
      };
      const syncKnobUi = (key) => {
        const k = KNOBS[key];
        const v = knobValueOf(key);
        const en = knobEnabled(key);
        const canEdit = steerState.engine !== 'none' && !isManagedAp(status);
        const isPreset = k.presets.includes(v);
        const showIn = !isPreset || customOpen[key];
        const wrap = container.querySelector(`.mx-knob[data-knob="${key}"]`);
        if (wrap && wrap.style) wrap.style.opacity = en ? '' : '.55';
        const seg = wrap && typeof wrap.querySelector === 'function' ? wrap.querySelector('.seg') : null;
        if (seg && seg.classList) seg.classList.toggle('off', !en);
        for (const b of qsa(`.mx-knob-opt[data-knob="${key}"]`)) {
          const on = isPreset && !customOpen[key] && Number(b.getAttribute('data-val')) === v;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
          b.disabled = !canEdit || !en;
        }
        const cb = container.querySelector(`.mx-knob-custom[data-knob="${key}"]`);
        if (cb) {
          cb.classList.toggle('active', showIn);
          cb.setAttribute('aria-pressed', String(showIn));
          cb.setAttribute('aria-expanded', String(showIn));
          cb.textContent = isPreset ? 'Custom' : `Custom: ${knobLabel(key, v)}`;
          cb.disabled = !canEdit || !en;
        }
        const inRow = container.querySelector(`.mx-knob-in[data-knob="${key}"]`);
        if (inRow && inRow.style) inRow.style.display = showIn ? 'flex' : 'none';
        for (const el of qsa(`.mx-knob-num[data-knob="${key}"], .mx-knob-set[data-knob="${key}"]`)) el.disabled = !canEdit || !en;
        if (!en) showKnobErr(key, '');
      };
      const syncAllKnobs = () => { for (const key of Object.keys(KNOBS)) syncKnobUi(key); };

      const syncAssistUi = (enabled, level) => {
        currentAssistLevel = level;
        const canEdit = steerState.engine !== 'none' && !isManagedAp(status);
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
        syncKnobUi('assist');
        syncKnobUi('aggr');
      };

      const bindOpenWireless = () => {
        const ow = container.querySelector('.mx-open-wireless');
        if (ow) ow.addEventListener('click', () => {
          if (typeof api.navigate === 'function') api.navigate('main-wi-fi');
          else location.hash = 'main-wi-fi';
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
          syncKnobUi('diff');
          syncKnobUi('aggr');
          // usteer's "move when stronger by" belongs to Seamless roaming: 0 while it is off. The save syncs APs.
          if (steerState.engine === 'usteer') await enqueueSteerSave(() => {}, null, null);
          else await syncAdoptedAps(api, status);
        } catch {
          roam.checked = !wanted;
          api.toast('Could not change roaming');
        } finally {
          busy = Math.max(0, busy - 1);
          roam.disabled = isManagedAp(status);
        }
      });

      const enqueueSteerSave = (revertFn, okMsg, lockEl) => {
        if (lockEl) lockEl.disabled = true;
        busy++;
        const run = steerQueue.then(async () => {
          const next = {
            roamingOn: Boolean(roam && roam.checked),
            bandSteering: Boolean(bandSteer && bandSteer.checked),
            roamAssist: (assistToggle && assistToggle.checked) ? currentAssistLevel : 'off',
            tune: { ...tuneCur }
          };
          await saveSteeringState(api, steerState, next);
          steerState.bandSteering = next.bandSteering;
          steerState.roamAssist = next.roamAssist;
          steerState.tune = { ...tuneCur };
          if (steerState.engine === 'usteer') {
            const raw = { ...(steerState.usteerRaw || {}), ...usteerValues(next) };
            if (next.bandSteering) for (const opt of USTEER_UNSET_WHEN_BAND_ON) delete raw[opt];
            steerState.usteerRaw = raw;
          }
          if (okMsg) api.toast(okMsg);
          await syncAdoptedAps(api, status);
        }).catch((err) => {
          revertFn();
          api.toast((err && err.message) || 'Could not update steering settings');
        }).finally(() => {
          busy = Math.max(0, busy - 1);
          if (lockEl && steerState.engine !== 'none' && !isManagedAp(status)) lockEl.disabled = false;
        });
        steerQueue = run;
        return run;
      };

      if (bandSteer) bandSteer.addEventListener('change', () => {
        const prev = !bandSteer.checked;
        syncKnobUi('band');
        syncKnobUi('aggr');
        void enqueueSteerSave(
          () => { bandSteer.checked = prev; syncKnobUi('band'); syncKnobUi('aggr'); },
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
          const chosen = Number((btn.getAttribute && btn.getAttribute('data-val')) || KNOBS.assist.def);
          commitKnob('assist', chosen);
        });
      }

      const KNOB_MSG = {
        diff: (n) => `Devices move to a router stronger by ${n} dB`,
        band: (n) => `Band Steering from ${n} dBm on 2.4 GHz`,
        assist: (n) => `Roaming assistant set to ${n} dBm`,
        aggr: (n) => `Moving devices: ${knobLabel('aggr', n)}`
      };
      /** Save one knob value (preset or a validated Custom one); on failure the previous value comes back. */
      const commitKnob = (key, n) => {
        if (steerState.engine === 'none' || isManagedAp(status) || !knobEnabled(key)) return;
        showKnobErr(key, '');
        if (key === 'assist') {
          const prevLevel = currentAssistLevel;
          customOpen.assist = false;
          if (String(n) === prevLevel) { syncKnobUi('assist'); return; }
          syncAssistUi(true, String(n));
          void enqueueSteerSave(() => { syncAssistUi(Boolean(assistToggle && assistToggle.checked), prevLevel); }, KNOB_MSG.assist(n), null);
          return;
        }
        const prev = tuneCur[key];
        customOpen[key] = false;
        if (n === prev) { syncKnobUi(key); return; }
        tuneCur[key] = n;
        syncKnobUi(key);
        void enqueueSteerSave(() => { tuneCur[key] = prev; syncKnobUi(key); }, KNOB_MSG[key](n), null);
      };
      for (const btn of qsa('.mx-knob-opt')) {
        const key = btn.getAttribute('data-knob');
        if (key === 'assist' || !KNOBS[key]) continue; // the assist presets keep their own handler below
        btn.addEventListener('click', () => commitKnob(key, Number(btn.getAttribute('data-val'))));
      }
      for (const btn of qsa('.mx-knob-custom')) {
        const key = btn.getAttribute('data-knob');
        if (!KNOBS[key]) continue;
        btn.addEventListener('click', () => {
          if (!knobEnabled(key)) return;
          customOpen[key] = true;
          syncKnobUi(key);
          const inp = container.querySelector(`.mx-knob-num[data-knob="${key}"]`);
          if (inp && typeof inp.focus === 'function') { inp.value = String(knobValueOf(key)); inp.focus(); }
        });
      }
      const setFromInput = (key) => {
        const inp = container.querySelector(`.mx-knob-num[data-knob="${key}"]`);
        if (!inp) return;
        const k = KNOBS[key];
        const n = parseKnob(key, inp.value);
        if (n == null) {
          showKnobErr(key, `Enter a whole number from ${k.min} to ${k.max}${k.unit ? ` ${k.unit}` : ''}.`);
          if (typeof inp.setAttribute === 'function') inp.setAttribute('aria-invalid', 'true');
          return;
        }
        if (typeof inp.removeAttribute === 'function') inp.removeAttribute('aria-invalid');
        commitKnob(key, n);
      };
      for (const btn of qsa('.mx-knob-set')) {
        const key = btn.getAttribute('data-knob');
        if (KNOBS[key]) btn.addEventListener('click', () => setFromInput(key));
      }
      for (const inp of qsa('.mx-knob-num')) {
        const key = inp.getAttribute('data-knob');
        if (!KNOBS[key]) continue;
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); setFromInput(key); }
          if (e.key === 'Escape') { customOpen[key] = false; showKnobErr(key, ''); syncKnobUi(key); }
        });
      }
      syncAllKnobs();

      const openBeacons = container.querySelector('.mx-open-beacons');
      if (openBeacons) openBeacons.addEventListener('click', () => { location.hash = 'beacons'; });

      const refreshBtn = container.querySelector('.mx-refresh');
      if (refreshBtn) refreshBtn.addEventListener('click', () => { void render(true); });

      const leave = container.querySelector('.mx-leave');
      if (leave) leave.addEventListener('click', async () => {
        let liveNodes = nodes;
        if (status.role === 'controller') {
          try {
            const nr = await api.ubus.call('flux.mesh', 'nodes', { refresh: true });
            if (nr && Array.isArray(nr.nodes)) liveNodes = nr.nodes;
          } catch { /* keep cached nodes */ }
        }
        const activeAdopted = (Array.isArray(liveNodes) ? liveNodes : []).filter(
          (x) => !x.self && x.role !== 'controller' && x.mode !== 'monitor'
        );
        const L = api.copy && api.copy.leaveNetwork;
        // `restore`: same choice as the Leave dialog on Beacons (go back to the pre-Adopt backup).
        const doLeave = async (restore) => {
          leave.disabled = true;
          busy++;
          try {
            const r = await api.ubus.call('flux.mesh', 'leave', { restore_snapshot: restore });
            // Refused, e.g. an access point that is connected over Wi-Fi only.
            if (r && (r.ok === false || r.ok === 0)) {
              busy = Math.max(0, busy - 1);
              leave.disabled = false;
              api.toast(r.message || 'The router refused to leave the mesh.');
              return;
            }
            const done = status.role === 'agent' && L ? L.left(restore) : restore ? 'Left the mesh and restored pre-Adopt settings.' : 'Left the mesh';
            api.toast(`${done}${r && r.note ? ' ' + r.note : ''}`);
            busy--; render();
          }
          catch { busy = Math.max(0, busy - 1); leave.disabled = false; api.toast(status.role === 'agent' ? 'Could not leave the network' : 'Could not leave the mesh'); }
        };
        // Every leave states its consequence first (AGENTS.md §6), in the same popup as Beacons.
        const gwOrphans = status.role === 'controller' && activeAdopted.length > 0;
        const wirelessOnly = gwOrphans ? activeAdopted.filter((x) => x.backhaul === 'wireless') : [];
        const canRestore = status.role === 'agent' && status.mode !== 'monitor' && Boolean(info && info.snapshot_available);
        const list = activeAdopted.map((x) => x.name || x.ip || 'Beacon').join(', ');
        const gwParagraphs = gwOrphans
          ? [
              `${activeAdopted.length} Adopted AP${activeAdopted.length === 1 ? '' : 's'} still online: ${list}. They will become orphaned and stop receiving Wi-Fi syncs if this Gateway leaves.`,
              ...(wirelessOnly.length
                ? [
                    `${wirelessOnly.map((x) => x.name || x.ip || 'Beacon').join(', ')} ${wirelessOnly.length === 1 ? 'is' : 'are'} connected over Wi-Fi only (no network cable). Leaving the mesh removes that link, so ${wirelessOnly.length === 1 ? 'it' : 'they'} will be cut off and unreachable until you connect a cable.`
                  ]
                : [])
            ]
          : ['Fast roaming between routers is turned off on this router.'];
        const opts = status.role === 'agent' && L
          ? {
              title: L.title,
              confirmLabel: L.confirmLabel,
              paragraphs: [L.adopted(status.gateway_ip || '192.168.1.1'), L.limitsNote, ...(L.eraseInBeacons ? [L.eraseInBeacons()] : [])],
              checkbox: canRestore ? L.restoreLabel : '',
              checkboxHint: canRestore ? L.restoreHint : ''
            }
          : {
              title: 'Leave the mesh?',
              confirmLabel: gwOrphans ? 'Leave anyway' : 'Leave mesh',
              paragraphs: gwParagraphs
            };
        if (typeof api.ask !== 'function') { api.toast('Update Flux to leave from this page, or use Beacons.'); return; }
        asking = true;
        let res;
        try { res = await api.ask({ ...opts, danger: true }); } finally { asking = false; }
        if (res && res.confirmed) void doLeave(Boolean(res.checked));
      });
    }

    // Roaming health buttons: one delegated listener, since the card repaints on its own.
    const onHealthClick = (ev) => {
      const t = ev && ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('button') : null;
      if (!t || t.disabled || !t.classList) return;
      if (t.classList.contains('mx-health-refresh')) void checkHealth();
      else if (t.classList.contains('mx-health-fixall')) void fixHealth();
      else if (t.classList.contains('mx-health-fix')) void fixHealth([t.getAttribute('data-id')]);
    };
    if (typeof container.addEventListener === 'function') container.addEventListener('click', onHealthClick);

    let refreshTimer = null;
    render();
    refreshTimer = setInterval(() => {
      if (!alive || (typeof document !== 'undefined' && document.hidden)) return;
      if (isInteracting()) return;
      void render(true, true);
    }, AUTO_MS);
    // Tick the badge text only (no re-render): cheap and does not disturb the user.
    const countdownTimer = setInterval(() => {
      // Every badge (Roaming health and Routers in this mesh): same 60 s cycle.
      const els = typeof container.querySelectorAll === 'function' ? container.querySelectorAll('.mx-ar-t') : [container.querySelector('.mx-ar-t')];
      for (const el of els) if (el) el.textContent = `Auto · ${countdownText()}`;
    }, 1000);
    return () => {
      alive = false;
      if (typeof container.removeEventListener === 'function') container.removeEventListener('click', onHealthClick);
      if (refreshTimer) clearInterval(refreshTimer);
      clearInterval(countdownTimer);
    };
  }
};
