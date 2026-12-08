// Flux Mesh Wi-Fi — drives `flux.mesh` rpcd helper and optionally transitions
// newly joined satellite routers cleanly into Wired Access Point mode.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
));

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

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
        <p class="hint" style="margin:0 0 10px">Install the <span class="mono">flux-mesh</span> package to enable it. It adds seamless roaming
          (<span class="mono">dawn</span>) and mesh discovery (<span class="mono">umdns</span>), and a small helper this screen talks to.</p>
        <p class="hint" style="margin:0">On each router you want in the mesh: <span class="mono">apk add flux-mesh</span>, then reopen this screen.</p>
      </div></div>`;

    const loading = (msg) => `
      <div class="page-head"><div><div class="breadcrumb">Wi-Fi &amp; Mesh</div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>
      <div class="panel" style="max-width:720px"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">${esc(msg)}</div></div>`;

    const roleLabel = (r) => r === 'controller' ? 'Main router' : r === 'agent' ? 'Mesh point' : 'Standalone';

    const suggestSatIp = (ip) => {
      const p = String(ip || '').split('.');
      if (p.length === 4) {
        if (p[3] !== '1') return p.join('.');
        p[3] = '2';
        return p.join('.');
      }
      return '192.168.1.2';
    };

    const suggestGw = (ip) => {
      const p = String(ip || '').split('.');
      if (p.length === 4) {
        p[3] = '1';
        return p.join('.');
      }
      return '192.168.1.1';
    };

    const view = (info, status, nodes, apState) => {
      const n = Array.isArray(nodes) ? nodes : [];
      const rows = n.length ? n.map((x) => {
        const rowCls = x.self ? 'mx-row-self' : x.role === 'controller' ? 'mx-row-main' : '';
        const roleHtml = x.role === 'controller'
          ? `<span class="statechip st-ok">${esc(roleLabel(x.role))}</span>`
          : esc(roleLabel(x.role));
        const linkHtml = x.signal != null && x.signal !== ''
          ? `<span class="mono">${esc(x.signal)} dBm</span>`
          : x.self
            ? '<span class="statechip st-sched">This router</span>'
            : `<span class="chip" style="margin:0">${esc(x.backhaul === 'wireless' ? 'Wireless' : 'Wired')}</span>`;
        return `
        <tr class="${rowCls}">
          <td><div class="cname"><span class="mi"><svg width="17" height="17" aria-hidden="true"><use href="#d-router"/></svg></span>
            <span><b>${esc(x.name || x.ip || 'node')}</b><small class="mono">${esc(x.ip || '')}</small></span></div></td>
          <td>${roleHtml}</td>
          <td>${linkHtml}</td>
        </tr>`;
      }).join('') : `<tr><td colspan="3" style="color:var(--muted);padding:18px">Only this router so far.</td></tr>`;

      const code = status.join_code || '';
      const dawnWarn = info && info.dawn === false
        ? `<div class="hint" style="margin-top:8px">Tip: install <span class="mono">dawn</span> for the smoothest roaming between routers.</div>` : '';

      const alreadyAp = apState && apState.currentMode === 'wired_ap';
      const defaultIp = suggestSatIp(apState && apState.lanIp);
      const defaultGw = (apState && apState.lanGateway) || suggestGw(defaultIp);
      const canSwitchAp = Boolean(api.ap && apState);

      return `
      <div class="page-head"><div><div class="breadcrumb">Wi-Fi &amp; Mesh</div><h1>Mesh Wi-Fi</h1>
        <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p></div></div>

      <div class="tiles" style="grid-template-columns:repeat(3,1fr);max-width:720px;margin:0 auto 18px">
        <div class="tile"><div class="k">This router</div><div class="v" style="font-size:16px;margin-top:11px">${esc(roleLabel(status.role))}</div></div>
        <div class="tile"><div class="k">Backhaul</div><div class="v" style="font-size:16px;margin-top:11px">${esc(status.backhaul || 'wired')}</div></div>
        <div class="tile"><div class="k">Routers</div><div class="v">${n.length || 1}</div></div>
      </div>

      <div class="panel" style="max-width:720px;margin-bottom:16px">
        <div class="panel-h"><h2>Seamless roaming</h2><span class="sub">802.11r / k / v${info && info.dawn ? ' · dawn' : ''}</span></div>
        <div class="panel-b">
          <div class="form-row">
            <div class="lbl">Hand devices between routers automatically
              <small>phones switch to the strongest router without dropping</small></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" class="mx-roam" ${status.roaming ? 'checked' : ''}/>
              <span class="track"></span><span class="knob"></span></label></div>
          </div>
          ${dawnWarn}
        </div>
      </div>

      <div class="panel" style="max-width:720px;margin-bottom:16px">
        <div class="panel-h">
          <h2>Routers in this mesh</h2>
          <span class="sub">${n.length || 1}</span>
          <button class="btn sm ghost mx-refresh" type="button" style="min-width:auto;height:30px;padding:0 10px">Refresh</button>
        </div>
        <div style="overflow-x:auto"><table class="clients">
          <thead><tr><th>Router</th><th>Role</th><th>Link</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>

      <div class="panel" style="max-width:720px;margin-bottom:16px">
        <div class="panel-h"><h2>Role</h2><span class="sub">${esc(roleLabel(status.role))}</span></div>
        <div class="panel-b">
          <div class="hint" style="margin:0 0 12px">${status.role === 'controller'
            ? 'This router leads the mesh. Add satellites with the code below.'
            : status.role === 'agent'
              ? 'This router is a mesh point following the main router.'
              : 'Standalone. Make this the main router, or join an existing mesh below.'}</div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${status.role !== 'controller' ? '<button class="btn primary mx-makemain" type="button">Make this the main router</button>' : ''}
            ${status.role !== 'standalone' ? '<button class="btn mx-leave" type="button">Leave mesh</button>' : ''}
          </div>
        </div>
      </div>

      ${status.role === 'controller' ? `
      <div class="panel" style="max-width:720px;margin-bottom:16px">
        <div class="panel-h"><h2>Add another router</h2><span class="sub">extend coverage</span></div>
        <div class="panel-b">
          <ol style="margin:0 0 4px;padding-left:20px;line-height:1.9">
            <li>Install Flux + <span class="mono">flux-mesh</span> on the second router.</li>
            <li>Open Mesh Wi-Fi → <b>Join an existing mesh</b> on the second router and paste this code (we’ll sync Wi-Fi &amp; switch it to Wired Access Point mode).</li>
            <li>Connect an Ethernet cable from any LAN port on this router to the second router.</li>
          </ol>
          <div class="form-row" style="border:0"><div class="lbl">Join code</div>
            <div class="ctl" style="flex-wrap:nowrap"><input type="text" class="mx-code mono" readonly value="${esc(code)}" style="flex:1 1 0;min-width:0" />
              <button class="btn mx-copy" type="button" style="min-width:96px;flex:0 0 auto">Copy</button></div></div>
        </div>
      </div>` : ''}

      ${status.role !== 'controller' ? `
      <div class="panel" style="max-width:720px">
        <div class="panel-h"><h2>Join an existing mesh</h2><span class="sub">for a satellite router</span></div>
        <div class="panel-b">
          <div class="form-row"><div class="lbl">Join code<small>from the main router’s Mesh screen</small></div>
            <div class="ctl" style="flex-wrap:nowrap"><input type="text" class="mx-joincode mono" placeholder="paste code" style="flex:1 1 0;min-width:0" />
              <button class="btn primary mx-join" type="button" style="min-width:96px;flex:0 0 auto">Join</button></div></div>

          ${canSwitchAp && !alreadyAp ? `
          <div class="form-row">
            <div class="lbl">Switch to Wired Access Point mode
              <small>Optional: turn off DHCPv4, IPv6 RA/DHCPv6, WAN, and firewall when converting this router into a wired mesh point</small></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" class="mx-ap" />
              <span class="track"></span><span class="knob"></span></label></div>
          </div>
          <div class="mx-ap-opts" style="display:none">
            <div class="form-row"><div class="lbl">Access Point IP</div>
              <div class="ctl">
                <select class="mx-ap-proto">
                  <option value="static" ${(apState.lanProto !== 'dhcp') ? 'selected' : ''}>Fixed IP (Recommended)</option>
                  <option value="dhcp" ${(apState.lanProto === 'dhcp') ? 'selected' : ''}>Automatic (DHCP from main router)</option>
                </select>
              </div>
            </div>
            <div class="mx-ap-static" style="${apState.lanProto === 'dhcp' ? 'display:none' : ''}">
              <div class="form-row"><div class="lbl">AP IP address</div>
                <div class="ctl"><input type="text" class="mx-ap-ip mono" value="${esc(defaultIp)}" /></div></div>
              <div class="form-row" style="border:0"><div class="lbl">Main router gateway</div>
                <div class="ctl"><input type="text" class="mx-ap-gw mono" value="${esc(defaultGw)}" /></div></div>
            </div>
          </div>` : alreadyAp ? `
          <div class="hint" style="margin-top:4px">This router is already in <b>Wired Access Point mode</b>.</div>` : ''}

          <div class="hint" style="margin-top:8px">Copies your main router’s Wi-Fi name, password, security, and 802.11r fast roaming, and enables Wi-Fi on every radio.</div>
        </div>
      </div>` : ''}`;
    };

    const setHTML = (html) => { if (alive) container.innerHTML = html; };

    async function render(forceRefresh = false) {
      setHTML(loading(forceRefresh ? 'Refreshing mesh routers…' : 'Checking mesh status…'));
      let info, status, nodes, apState;
      try {
        status = await api.ubus.call('flux.mesh', 'status', {});
      } catch (e) {
        setHTML(notInstalled());
        return;
      }
      const [infoRes, nodesRes, apRes] = await Promise.all([
        api.ubus.call('flux.mesh', 'info', {}).catch(() => ({})),
        api.ubus.call('flux.mesh', 'nodes', forceRefresh ? { refresh: true } : {}).catch(() => ({ nodes: [] })),
        api.ap ? api.ap.loadState().catch(() => null) : Promise.resolve(null)
      ]);
      info = infoRes;
      nodes = nodesRes && nodesRes.nodes;
      apState = apRes;
      if (!alive) return;

      setHTML(view(info || {}, status || {}, nodes || [], apState));

      const roam = container.querySelector('.mx-roam');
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

      const refreshBtn = container.querySelector('.mx-refresh');
      if (refreshBtn) refreshBtn.addEventListener('click', () => { void render(true); });

      const copy = container.querySelector('.mx-copy');
      if (copy) copy.addEventListener('click', () => {
        const el = container.querySelector('.mx-code');
        if (!el || !el.value) { api.toast('No join code yet'); return; }
        try { navigator.clipboard.writeText(el.value); api.toast('Join code copied'); }
        catch { el.select(); api.toast('Select and copy the code'); }
      });

      const makeMain = container.querySelector('.mx-makemain');
      if (makeMain) makeMain.addEventListener('click', async () => {
        makeMain.disabled = true;
        try {
          await api.ubus.call('flux.mesh', 'set_role', { role: 'controller', backhaul: 'wired' });
          api.toast('This router is now the mesh main');
          render();
        } catch { makeMain.disabled = false; api.toast('Could not change role'); }
      });

      const leave = container.querySelector('.mx-leave');
      if (leave) leave.addEventListener('click', async () => {
        leave.disabled = true;
        try { await api.ubus.call('flux.mesh', 'leave', {}); api.toast('Left the mesh'); render(); }
        catch { leave.disabled = false; api.toast('Could not leave the mesh'); }
      });

      const apToggle = container.querySelector('.mx-ap');
      const apOptsBox = container.querySelector('.mx-ap-opts');
      const apProtoSel = container.querySelector('.mx-ap-proto');
      const apStaticBox = container.querySelector('.mx-ap-static');
      if (apToggle && apOptsBox) {
        apToggle.addEventListener('change', () => {
          apOptsBox.style.display = apToggle.checked ? '' : 'none';
        });
      }
      if (apProtoSel && apStaticBox) {
        apProtoSel.addEventListener('change', () => {
          apStaticBox.style.display = apProtoSel.value === 'dhcp' ? 'none' : '';
        });
      }

      const join = container.querySelector('.mx-join');
      if (join) join.addEventListener('click', async () => {
        const el = container.querySelector('.mx-joincode');
        const codeVal = el && el.value.trim();
        if (!codeVal) { api.toast('Paste the join code first'); return; }

        const switchAp = Boolean(apToggle && apToggle.checked && api.ap && apState);
        const lanProto = apProtoSel ? apProtoSel.value : 'static';
        const ipEl = container.querySelector('.mx-ap-ip');
        const gwEl = container.querySelector('.mx-ap-gw');
        const apIp = ipEl ? ipEl.value.trim() : '';
        const apGw = gwEl ? gwEl.value.trim() : '';

        if (switchAp && lanProto === 'static') {
          if (!IPV4_RE.test(apIp)) { api.toast('Enter a valid AP IP address (e.g. 192.168.1.2)'); return; }
          if (apGw && !IPV4_RE.test(apGw)) { api.toast('Enter a valid main router gateway IP'); return; }
        }

        join.disabled = true;
        try {
          const r = await api.ubus.call('flux.mesh', 'join', { code: codeVal });
          if (!r || !r.ok) {
            join.disabled = false;
            api.toast((r && r.message) || "That join code isn't valid");
            return;
          }
          api.toast(r.message || 'Joined the mesh');

          if (switchAp) {
            await api.ap.applyWired({
              state: apState,
              lanProto,
              lanIp: apIp,
              lanNetmask: apState.lanNetmask || '255.255.255.0',
              lanGateway: apGw,
              lanDns: apGw || apState.lanDns || '192.168.1.1',
              includeWanPort: Boolean(apState.canBridgeWanPort),
              disableServices: true,
              syncWifi: false,
              wifiSsid: r.ssid || '',
              wifiEncryption: 'sae-mixed',
              wifiKey: '',
              fastRoaming: true
            });
            const newIp = lanProto === 'static' && apIp !== apState.lanIp ? apIp : undefined;
            if (api.confirm) {
              api.confirm('Wired Access Point & Mesh Join', {
                timeout: 90,
                newIp,
                onKeep: () => { void render(); },
                onRevert: () => { void render(); }
              });
            }
            return;
          }
          render();
        } catch (err) {
          join.disabled = false;
          api.toast((err && err.message) || 'Could not join the mesh');
        }
      });
    }

    render();
    return () => { alive = false; };
  }
};
