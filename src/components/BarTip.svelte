<script lang="ts">
  import { tr } from '../lib/i18n';
  // Instant, colour-coded tooltip for one chart bar. The parent bar gets class "has-tip" and
  // tabindex="0": CSS (app.css) shows this only while that bar is hovered or focused, so it
  // appears immediately (unlike the browser's delayed `title`) and also works by keyboard/tap.
  interface Props {
    label: string;
    down: string;
    up: string;
    /** Keep the tip inside the chart near its left/right edges. */
    align?: 'start' | 'center' | 'end';
  }

  let { label, down, up, align = 'center' }: Props = $props();
</script>

<div class="bartip {align}" role="tooltip">
  <b>{label}</b>
  <span class="bt-row"><i class="bt-dot dn" aria-hidden="true"></i>{tr('common.download', 'Download')} <b>{down}</b></span>
  <span class="bt-row"><i class="bt-dot up" aria-hidden="true"></i>{tr('common.upload', 'Upload')} <b>{up}</b></span>
</div>
