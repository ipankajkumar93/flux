<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { TIMEOUT_MS } from '../lib/defaults';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { bandSlugs } from '../lib/subTabs';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import AutoChannelPanel from '../components/wireless/AutoChannelPanel.svelte';
  import Loading from '../components/Loading.svelte';
  import { channelWeight, overlapShare, sameBlock, type PickBand } from '../lib/channelPick';
  import { IwinfoScan, callChecked, type WirelessRadio } from '../lib/schemas';
  import { wirelessStatus } from '../lib/net';
  import { loadWireless, setRadioChannel, waitForRadiosHealthy, htmodeWidthMhz, type WifiRadio } from '../lib/wireless';
  import { startRollbackConfirm } from '../lib/confirm';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';

  interface Neighbor {
    ssid: string;
    bssid: string;
    channel: number;
    signalDbm: number;
    radioId: string;
    bandLabel: string;
    band: string;
  }

  let radios = $state<WifiRadio[]>([]);
  let neighbors = $state<Neighbor[]>([]);
  let scanning = $state(true); // the first scan starts when the card above has loaded
  let error = $state('');
  const slugs = $derived(bandSlugs(radios.map((r) => r.bandLabel)));
  const selBand = $derived(
    (radios[slugs.indexOf($subPath[0] ?? '')] ?? radios.find((r) => r.band === '24') ?? radios[0])?.band ?? '24'
  );

  async function scan() {
    scanning = true;
    error = '';
    try {
      const [rList, wst] = await Promise.all([
        loadWireless(),
        wirelessStatus().catch(() => ({}) as Record<string, WirelessRadio>)
      ]);
      radios = rList;

      const found: Neighbor[] = [];
      for (const radio of radios) {
        const ifname = (wst?.[radio.id]?.interfaces ?? []).map((x) => x.ifname).find(Boolean);
        try {
          const res = await callChecked(IwinfoScan, 'iwinfo', 'scan', { device: ifname || radio.id }, { timeoutMs: TIMEOUT_MS.wifiScan, retries: 0 });
          for (const x of res.results) {
            found.push({
              ssid: x.ssid || '(hidden)',
              bssid: x.bssid || '',
              channel: x.channel || 0,
              signalDbm: x.signal || -90,
              radioId: radio.id,
              bandLabel: radio.bandLabel,
              band: radio.band
            });
          }
        } catch { /* radio may not support scan */ }
      }
      neighbors = found.sort((a, b) => b.signalDbm - a.signalDbm);
    } catch {
      error = tr('channelScanner.couldNotScanNearbyWi', 'Could not scan nearby Wi-Fi channels (requires rpcd-mod-iwinfo).');
    } finally {
      scanning = false;
    }
  }

  let activeRadio = $derived(radios.find((r) => r.band === selBand) ?? radios[0]);
  let bandNeighbors = $derived(neighbors.filter((n) => n.band === selBand));
  let legalNums = $derived((activeRadio?.legalChannels ?? []).map((c) => Number(c.channel)).filter((n) => n > 0));
  let candidateChannels = $derived((() => {
    if (selBand === '24') {
      const pref = [1, 6, 11];
      const filtered = legalNums.length ? pref.filter((c) => legalNums.includes(c)) : pref;
      return filtered.length ? filtered : (legalNums.length ? legalNums : pref);
    }
    if (selBand === '6') {
      return legalNums.length ? legalNums.slice(0, 10) : [1, 5, 21, 37, 53, 69, 85];
    }
    // Without a country (world regulatory domain) only the always-allowed lower 5 GHz channels are
    // safe to offer: 149+ fails to start on a world domain (C-35).
    const pref5 = legalNums.length || activeRadio?.country ? [36, 40, 44, 48, 149, 153, 157, 161] : [36, 40, 44, 48];
    const filtered = legalNums.length ? pref5.filter((c) => legalNums.includes(c)) : pref5;
    return filtered.length ? filtered : (legalNums.length ? legalNums.slice(0, 10) : pref5);
  })());
  let channelMhz = $derived(new Map((activeRadio?.legalChannels ?? []).map((c) => [Number(c.channel), c.mhz])));
  let chWidth = $derived(htmodeWidthMhz(activeRadio?.htmode ?? ''));
  let pickBand = $derived<PickBand>(selBand === '24' || selBand === '6' ? selBand : '5');
  // The same weights as the router's own check (Automatic channel), so both name the same channel.
  let ownSsids = $derived(radios.flatMap((r) => r.ssids.map((s) => s.ssid)));
  let near = $derived(bandNeighbors.map((n) => ({ ssid: n.ssid, channel: n.channel, signal: n.signalDbm })));
  let channelLoad = $derived(candidateChannels.map((ch) => ({
    ch,
    mhz: channelMhz.get(ch) ?? null,
    count: near.filter((n) => overlapShare(pickBand, ch, n.channel, chWidth) > 0).length,
    score: channelWeight(pickBand, ch, chWidth, near, ownSsids)
  })));
  let clearest = $derived([...channelLoad].sort((a, b) => a.score - b.score || a.count - b.count)[0]);
  let maxScore = $derived(Math.max(40, ...channelLoad.map((c) => c.score)));

  let applying = $state(false);
  async function applyChannel(ch: number) {
    if (!activeRadio || applying) return;
    applying = true;
    const radioId = activeRadio.id;
    try {
      await setRadioChannel(radioId, String(ch));
      startRollbackConfirm(`Switch ${activeRadio.bandLabel} to channel ${ch}`, { onKeep: scan, onRevert: scan });
      // Confirm the radio really broadcasts on the new channel (some channels fail to start).
      void waitForRadiosHealthy([radioId]).then((warns) => { for (const w of warns) toast(w, 'error'); });
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not switch channel', 'error');
    } finally {
      applying = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('channelScanner.seeNearbyWiFiInterference', 'See nearby Wi-Fi interference and switch to the clearest channel.')}</p>
  </div>
  <button class="btn primary" onclick={scan} disabled={scanning}><Icon name="i-refresh" size={14} /> {scanning ? tr('common.scanning', 'Scanning…') : tr('common.rescan', 'Rescan')}</button>
</div>

<AutoChannelPanel onChanged={scan} onReady={scan} />

{#if error}
  <div class="panel"><div class="panel-b u-c-crit-text">{error}</div></div>
{:else}
  <div class="seg" use:tabStrip>
    {#each radios as r, ki (ki)}
      <button class:active={selBand === r.band} onclick={() => selBand !== r.band && goSub([slugs[radios.indexOf(r)] ?? ''])}>{tr('channelScanner.now', '{bandLabel} (now: {channel})', { bandLabel: r.bandLabel, channel: r.channel })}</button>
    {/each}
  </div>

  <div class="panel u-mb-18" class:stale={scanning} aria-busy={scanning}>
    <div class="panel-h">
      <h2>{tr('channelScanner.channelCongestion', 'Channel congestion')}</h2>
      {#if scanning}<span class="statechip st-sched">{tr('common.updating', 'Updating…')}</span>{/if}
      {#if clearest && activeRadio && !$session.readOnly}
        {#if activeRadio.uplinks.length}
          <span class="statechip st-off u-ml-auto">{tr('autoChannel.uplink', 'Stays: this radio also receives your internet over Wi-Fi')}</span>
        {:else if sameBlock(pickBand, Number(activeRadio.channel), clearest.ch, chWidth)}
          <span class="statechip st-ok u-ml-auto">{tr('channelScanner.alreadyOnTheClearestChannel', 'Already on the clearest channel ({ch})', { ch: activeRadio.channel })}</span>
        {:else}
          <button class="btn sm primary u-ml-auto" onclick={() => applyChannel(clearest.ch)} disabled={scanning || applying}>
            {tr('channelScanner.useClearestCh', 'Use clearest (Ch {ch})', { ch: clearest.ch })}
          </button>
        {/if}
      {/if}
    </div>
    <div class="panel-b">
      {#if scanning && !channelLoad.length}
        <Loading at="channel-congestion" inline label={tr('channelScanner.scanningAirwaves', 'Scanning airwaves…')} />
      {:else}
      <div class="ch-grid">
        {#each channelLoad as c, ki (ki)}
          <div class="ch-col">
            <div class="ch-bar"><i style="height:{Math.max(8, Math.round((c.score / maxScore) * 100))}%;background:{c.ch === clearest?.ch ? 'var(--good)' : 'var(--accent)'}"></i></div>
            <b>{tr('channelScanner.ch2', 'Ch {ch}', { ch: c.ch })}</b>
            <span class="hint">{c.count} AP{c.count === 1 ? '' : 's'}</span>
          </div>
        {/each}
      </div>
      {/if}
    </div>
  </div>

  <div class="panel" class:stale={scanning} aria-busy={scanning}>
    <div class="panel-h">
      <h2>{tr('channelScanner.nearbyNetworks', 'Nearby networks ({count})', { count: bandNeighbors.length })}</h2>
      {#if scanning}<span class="statechip st-sched u-ml-auto">{tr('common.updating', 'Updating…')}</span>{/if}
    </div>
    <div class="tbl-desktop u-ox-auto"><table class="clients">
      <thead><tr><th>{tr('channelScanner.network', 'Network')}</th><th>{tr('common.channel', 'Channel')}</th><th>{tr('common.signal', 'Signal')}</th><th>BSSID</th></tr></thead>
      <tbody>
        {#each bandNeighbors as n, ki (ki)}
          <tr class="u-cursor-default">
            <td><b>{n.ssid}</b></td>
            <td class="mono">{tr('channelScanner.ch', 'Ch {channel}', { channel: n.channel })}</td>
            <td class="mono">{tr('channelScanner.dbm', '{signalDbm} dBm', { signalDbm: n.signalDbm })}</td>
            <td class="mono hint">{n.bssid}</td>
          </tr>
        {/each}
        {#if !bandNeighbors.length}
          <tr><td colspan="4" class="u-c-muted u-p-20">{scanning ? tr('channelScanner.scanningAirwaves', 'Scanning airwaves…') : tr('channelScanner.noNearbyNetworksFoundOn', 'No nearby networks found on this band.')}</td></tr>
        {/if}
      </tbody>
    </table></div>
    <div class="mcard-list">
      {#each bandNeighbors as n, ki (ki)}
        <div class="mcard">
          <div class="mcard-h">
            <b>{n.ssid}</b>
            <span class="chip mono">{tr('channelScanner.ch', 'Ch {channel}', { channel: n.channel })}</span>
          </div>
          <div class="mcard-meta mono">
            <span>{tr('channelScanner.dbm', '{signalDbm} dBm', { signalDbm: n.signalDbm })}</span>
            <span class="hint">{n.bssid}</span>
          </div>
        </div>
      {/each}
      {#if !bandNeighbors.length}
        <div class="mcard-empty">{scanning ? tr('channelScanner.scanningAirwaves', 'Scanning airwaves…') : tr('channelScanner.noNearbyNetworksFoundOn', 'No nearby networks found on this band.')}</div>
      {/if}
    </div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: `Selected band (${selBand === '24' ? '2.4 GHz' : selBand === '5' ? '5 GHz' : '6 GHz'}) channel assignment & nearby scan`, luci: 'Network → Wireless → [Selected Radio] → Edit → General Setup (channel) / Scan', config: '/etc/config/wireless (wifi-device)' }
  ]} />
{/if}

<style>
  .panel.stale > :not(.panel-h) { opacity: .42; pointer-events: none; transition: opacity .2s ease; }
  .ch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(70px, 1fr)); gap: 12px; align-items: end; }
  .ch-col { display: flex; flex-direction: column; align-items: center; gap: 5px; font-size: 13px; }
  .ch-bar { width: 100%; max-width: 44px; height: 90px; background: var(--panel-2); border-radius: 8px; display: flex; align-items: flex-end; overflow: hidden; border: 1px solid var(--line-soft); }
  .ch-bar i { width: 100%; display: block; border-radius: 6px 6px 0 0; transition: height .3s; }
</style>
