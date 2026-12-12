// Promise-based confirmation popup for code that cannot place a <Modal> itself (plugins). The host
// (<AskHost> in Shell) renders the request with the shared Modal, so it looks like every core dialog.
import { get, writable } from 'svelte/store';

export interface AskOptions {
  title: string;
  /** Plain-text paragraphs (rendered escaped). */
  paragraphs?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Optional checkbox label; its state comes back as `checked`. */
  checkbox?: string;
  /** Hint shown under the checkbox. */
  checkboxHint?: string;
}
export interface AskResult {
  confirmed: boolean;
  checked: boolean;
}
type Pending = AskOptions & { resolve: (r: AskResult) => void };

export const askState = writable<Pending | null>(null);

export function ask(opts: AskOptions): Promise<AskResult> {
  return new Promise((resolve) => {
    // A newer request replaces an older one; the older one reads as cancelled.
    get(askState)?.resolve({ confirmed: false, checked: false });
    askState.set({ ...opts, resolve });
  });
}

export function settleAsk(confirmed: boolean, checked = false): void {
  const cur = get(askState);
  askState.set(null);
  cur?.resolve({ confirmed, checked: confirmed && checked });
}
