<script lang="ts">
  // NTP client, Flux as the default page, and the HTTP → HTTPS redirect.
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';
  import TagInput from '../TagInput.svelte';

  interface Props {
    ntpEnabled: boolean;
    ntpServers: string;
    home: boolean;
    homeBusy: boolean;
    httpsRedirect: boolean;
    hasLuci: boolean;
    busy: boolean;
    onSaveNtp: () => void;
    onToggleHome: (e: Event) => void;
    onToggleHttps: (e: Event) => void;
  }
  let {
    ntpEnabled = $bindable(),
    ntpServers = $bindable(),
    home,
    homeBusy,
    httpsRedirect,
    hasLuci,
    busy,
    onSaveNtp,
    onToggleHome,
    onToggleHttps
  }: Props = $props();
</script>

<div class="panel" style="max-width:740px;margin-bottom:18px">
  <div class="panel-h">
    <h2>NTP Time Sync</h2>
    <span class="statechip {ntpEnabled ? 'st-ok' : 'st-sched'}">{ntpEnabled ? 'Active' : 'Off'}</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">Enable NTP client</div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" bind:checked={ntpEnabled} disabled={$session.readOnly} /><span class="track"
          ></span><span class="knob"></span>
        </label>
      </div>
    </div>
    {#if ntpEnabled}
      <div class="form-row">
        <div class="lbl">NTP servers<Help text="Time servers used to keep the router clock accurate." /></div>
        <div class="ctl">
          <TagInput
            bind:value={ntpServers}
            sep=" "
            placeholder="0.openwrt.pool.ntp.org"
            disabled={$session.readOnly ?? false}
          />
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}<div class="form-actions">
        <button class="btn primary" onclick={onSaveNtp} disabled={busy}>Save NTP</button>
      </div>{/if}
  </div>
</div>

<div class="panel" style="max-width:740px;margin-bottom:18px">
  <div class="panel-h"><h2>Web Access &amp; Default page</h2></div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        Open Flux at http://router/<Help
          text="Makes Flux the default landing page while LuCI stays at /cgi-bin/luci."
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input type="checkbox" checked={home} disabled={homeBusy || $session.readOnly} onchange={onToggleHome} /><span
            class="track"
          ></span><span class="knob"></span>
        </label>
        {#if hasLuci}<a class="hint" href="/cgi-bin/luci" target="_blank" rel="noopener">Open LuCI</a>{/if}
      </div>
    </div>
    <div class="form-row" style="border:0">
      <div class="lbl">
        Redirect HTTP to HTTPS<Help
          text="Forces encrypted HTTPS connections to the web UI (requires TLS certificate / flux-full)."
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            checked={httpsRedirect}
            disabled={busy || $session.readOnly}
            onchange={onToggleHttps}
          /><span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  </div>
</div>
