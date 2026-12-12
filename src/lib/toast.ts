import { writable } from 'svelte/store';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';
export interface Toast { id: number; msg: string; kind: ToastKind; }

let seq = 0;
export const toasts = writable<Toast[]>([]);

function inferKind(msg: string): ToastKind {
  if (/^(could not|failed|error|wrong|enter |choose |the |ports? |invalid|"|not a |something went|give )/i.test(msg.trim())) {
    return 'error';
  }
  return 'success';
}

export function dismissToast(id: number) {
  toasts.update((a) => a.filter((x) => x.id !== id));
}

export function toast(msg: string, kind?: ToastKind, durationMs?: number) {
  const k = kind ?? inferKind(msg);
  const t: Toast = { id: ++seq, msg, kind: k };
  toasts.update((a) => [...a.slice(-4), t]);
  const ms = durationMs ?? (k === 'error' ? 4500 : 3000);
  setTimeout(() => dismissToast(t.id), ms);
}

toast.success = (msg: string) => toast(msg, 'success');
toast.error = (msg: string) => toast(msg, 'error');
toast.warn = (msg: string) => toast(msg, 'warning');
toast.info = (msg: string) => toast(msg, 'info');

/** "What failed: why" for an error toast; just "What failed" when the error says nothing useful. */
export function failText(what: string, e: unknown): string {
  const why = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return why ? `${what}: ${why}` : what;
}
