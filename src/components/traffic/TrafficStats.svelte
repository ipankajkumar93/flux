<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The four headline boxes: current down/up, peak down, selected interface.
  import { fmtRate } from '../../lib/trafficMonitorView';

  interface Props {
    curDown: number;
    curUp: number;
    peak: number;
    selected: string;
    isWan: boolean;
  }
  let { curDown, curUp, peak, selected, isWan }: Props = $props();

  const dFmt = $derived(fmtRate(curDown));
  const uFmt = $derived(fmtRate(curUp));
  const pFmt = $derived(fmtRate(peak));
</script>

<div class="traffic-big">
  <div class="tbox">
    <div class="k"><span class="ar-badge down" aria-hidden="true">↓</span> {isWan ? tr('common.download', 'Download') : tr('trafficStats.received', 'Received')}</div>
    <div class="v">{dFmt.val}&nbsp;<small>{dFmt.unit}</small></div>
  </div>
  <div class="tbox">
    <div class="k"><span class="ar-badge up" aria-hidden="true">↑</span> {isWan ? tr('common.upload', 'Upload') : tr('trafficStats.sent', 'Sent')}</div>
    <div class="v">{uFmt.val}&nbsp;<small>{uFmt.unit}</small></div>
  </div>
  <div class="tbox">
    <div class="k">
      <span class="ar-badge down ghost" aria-hidden="true">↓</span>
      {isWan ? tr('trafficStats.peakDownload', 'Peak download') : tr('trafficStats.peakReceived', 'Peak received')}
    </div>
    <div class="v">{pFmt.val}&nbsp;<small>{pFmt.unit}</small></div>
  </div>
  <div class="tbox">
    <div class="k">{tr('common.interface', 'Interface')}</div>
    <div class="v" style="font-size:18px">{selected || '—'}</div>
  </div>
</div>
