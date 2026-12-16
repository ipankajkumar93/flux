// Overview live WAN graph painter (U-R5y): smoothed area curves, download green / upload blue,
// the larger series behind so neither area hides the other's line.
import { TRAFFIC_SAMPLES as N, chartMax } from './trafficMonitorView';

export interface GraphColors {
  down: string;
  up: string;
  line: string;
}

/** Paints both series on a cleared, DPR-scaled context `W` × `H` CSS px. */
export function drawWanGraph(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  dispDown: number[],
  dispUp: number[],
  colors: GraphColors
): void {
  // dispDown/dispUp always hold N entries (and arr below is one of them), so every index used in this function is in range.
  const maxV = chartMax(dispDown, dispUp);
  const padT = 4;
  const padB = 2;
  const gh = H - padT - padB;
  const X = (i: number) => (W * i) / (N - 1);
  const Y = (v: number) => Math.max(padT, Math.min(padT + gh, padT + gh * (1 - v / maxV)));

  // Faint mid gridline for scale.
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, padT + gh / 2);
  ctx.lineTo(W, padT + gh / 2);
  ctx.stroke();

  const trace = (arr: number[]) => {
    ctx.moveTo(X(0), Y(arr[0]!));
    for (let i = 1; i < N - 1; i++) {
      const xc = (X(i) + X(i + 1)) / 2;
      const yc = (Y(arr[i]!) + Y(arr[i + 1]!)) / 2;
      ctx.quadraticCurveTo(X(i), Y(arr[i]!), xc, yc);
    }
    ctx.quadraticCurveTo(X(N - 2), Y(arr[N - 2]!), X(N - 1), Y(arr[N - 1]!));
  };
  const series = (arr: number[], stroke: string, fillTop: string, fillBottom: string) => {
    ctx.beginPath();
    trace(arr);
    ctx.lineTo(X(N - 1), padT + gh);
    ctx.lineTo(X(0), padT + gh);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, padT, 0, padT + gh);
    g.addColorStop(0, fillTop);
    g.addColorStop(1, fillBottom);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.beginPath();
    trace(arr);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.75;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(X(N - 1) - 2, Y(arr[N - 1]!), 2.5, 0, 7);
    ctx.fillStyle = stroke;
    ctx.fill();
  };
  // Larger series behind, smaller in front, so neither area hides the other's line.
  let sumD = 0;
  let sumU = 0;
  for (let i = 0; i < N; i++) {
    sumD += dispDown[i]!;
    sumU += dispUp[i]!;
  }
  const dl = () => series(dispDown, colors.down, 'rgba(22,163,74,.36)', 'rgba(22,163,74,.05)');
  const ul = () => series(dispUp, colors.up, 'rgba(37,99,235,.34)', 'rgba(37,99,235,.06)');
  if (sumU > sumD) {
    ul();
    dl();
  } else {
    dl();
    ul();
  }
}
