import { writable } from 'svelte/store';

export interface UnsavedGuard {
  /** Human-readable section name shown in the confirmation popup. */
  label?: string;
  /** Returns true when this section has unapplied/unsaved changes. */
  isDirty: () => boolean;
  /** Saves/applies changes. Returns true on success, false if validation/apply failed. */
  save: () => Promise<boolean> | boolean;
  /** Reverts local unsaved edits back to saved data. */
  discard: () => void;
  /** Also ask before switching tabs inside the page (its edits do not survive that). */
  tabs?: boolean;
}

export interface UnsavedPromptState {
  open: boolean;
  labels: string[];
  busy: boolean;
}

const guards = new Map<symbol, UnsavedGuard>();

export const unsavedPrompt = writable<UnsavedPromptState>({
  open: false,
  labels: [],
  busy: false
});

let pendingProceed: (() => void) | null = null;
let activeGuards: UnsavedGuard[] = [];

/**
 * Registers an active unsaved-changes guard for the lifetime of a mounted screen or section.
 * Call the returned cleanup function in `onDestroy`.
 */
export function registerUnsavedGuard(guard: UnsavedGuard): () => void {
  const id = Symbol();
  guards.set(id, guard);
  return () => {
    guards.delete(id);
  };
}

/** Guards that also hold for a tab switch inside the page. */
export const tabGuards = (): UnsavedGuard[] => [...guards.values()].filter((g) => g.tabs);

/** True if any of the guards (by default every registered one) currently has unapplied edits. */
export function hasUnsavedChanges(list: Iterable<UnsavedGuard> = guards.values()): boolean {
  for (const g of list) {
    try {
      if (g.isDirty()) return true;
    } catch { /* ignore unmounting state access */ }
  }
  return false;
}

/**
 * Intercepts route navigation or sub-tab switches when unapplied edits exist.
 * Pass `overrideGuards` for scoped in-page switches, or omit to check all active guards.
 */
export function guardNavigation(proceed: () => void, overrideGuards?: UnsavedGuard[]): void {
  const source = overrideGuards ?? Array.from(guards.values());
  const dirty = source.filter((g) => {
    try { return g.isDirty(); }
    catch { return false; }
  });
  if (!dirty.length) {
    proceed();
    return;
  }
  activeGuards = dirty;
  pendingProceed = proceed;
  const labels = Array.from(new Set(dirty.map((g) => g.label).filter((x): x is string => Boolean(x))));
  unsavedPrompt.set({ open: true, labels, busy: false });
}

export function cancelUnsavedPrompt(): void {
  activeGuards = [];
  pendingProceed = null;
  unsavedPrompt.set({ open: false, labels: [], busy: false });
}

export function discardAndProceed(): void {
  const list = [...activeGuards];
  const next = pendingProceed;
  cancelUnsavedPrompt();
  for (const g of list) {
    try { g.discard(); } catch { /* ignore */ }
  }
  next?.();
}

export async function saveAndProceed(): Promise<void> {
  const list = [...activeGuards];
  const next = pendingProceed;
  unsavedPrompt.update((s) => ({ ...s, busy: true }));
  try {
    for (const g of list) {
      const ok = await g.save();
      if (!ok) {
        cancelUnsavedPrompt();
        return;
      }
    }
    cancelUnsavedPrompt();
    next?.();
  } catch {
    cancelUnsavedPrompt();
  }
}
