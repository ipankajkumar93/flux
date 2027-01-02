// The stable surface passed to every plugin's mount(). Keep this backwards
// compatible — plugins depend on it, so additions are fine but don't break
// existing shapes. Bump PLUGIN_API_VERSION only on a breaking change.
import { call, uciGet, uciSet, uciAdd, uciDelete, uciApplyRollback } from './ubus';
import { applyWithVerifiedConfirm, startRollbackConfirm } from './confirm';
import { loadApState, applyWiredAp } from './apMode';
import { toast } from './toast';
import { ask } from './ask';
import { LEAVE_NETWORK } from './leaveNetwork';
import { go, theme } from './stores';
import { autoSyncGatewayMesh } from './wirelessRun';
import type { FixExecutionResult, GatewayRoamingHealth } from './audit';
import { get } from 'svelte/store';

export const PLUGIN_API_VERSION = '1';

export interface PluginAPI {
  version: string;
  /** Talk to the router (same client the core uses). */
  ubus: {
    call: typeof call;
    uciGet: typeof uciGet;
    uciSet: typeof uciSet;
    uciAdd: typeof uciAdd;
    uciDelete: typeof uciDelete;
    /** Kept for older plugins: the same as applyVerified(), so a plugin cannot apply without a way back (S-38). */
    uciApply: () => Promise<void>;
    uciApplyRollback: typeof uciApplyRollback;
    /**
     * Apply staged changes with a rollback timer and confirm automatically once the router keeps
     * answering (AGENTS.md §4). Added in API v1 (backwards-compatible): feature-detect before use.
     */
    applyVerified: (opts?: { configs?: string[]; timeout?: number }) => Promise<void>;
  };
  /** Operation mode helpers for Access Point / Mesh onboarding. */
  ap: {
    loadState: typeof loadApState;
    applyWired: typeof applyWiredAp;
  };
  /** Trigger rollback confirmation dialog (required when changing LAN IP / mode). */
  confirm: typeof startRollbackConfirm;
  /** Show a toast notification. */
  toast: (msg: string) => void;
  /**
   * Ask for confirmation in Flux's own popup (never native confirm()). Added in API v1
   * (backwards-compatible): feature-detect before use.
   */
  ask: typeof ask;
  /** Shared wording for a joined router leaving the network (same as the Beacons dialog). */
  copy: { leaveNetwork: typeof LEAVE_NETWORK };
  /** Navigate to a screen/plugin by id. */
  navigate: (id: string) => void;
  /** Current theme, for plugins that draw their own charts. */
  getTheme: () => 'light' | 'dark';
  /**
   * Mesh helpers. Added in API v1 (backwards-compatible): feature-detect before use.
   * `syncAdopted` pushes the Gateway's Wi-Fi profile (incl. roaming/steering) to the signed-in
   * Adopted APs and reports the result itself, like a kept Main Wi-Fi change (HIL HW-5).
   */
  mesh: {
    syncAdopted: () => Promise<void>;
    /** Roaming health of this Gateway (null on an AP): see src/lib/roamingHealth.ts. */
    roamingHealth: () => Promise<GatewayRoamingHealth | null>;
    /** Fix the given (or all fixable) roaming findings: apply-with-rollback, then sync the Adopted APs. */
    fixRoaming: (h: GatewayRoamingHealth, ids?: string[]) => Promise<FixExecutionResult>;
    /** Puts Flux's own Wireless Backhaul card into `slot`; the same card moves when called again. */
    placeBackhaul: (slot: HTMLElement) => void;
  };
  /**
   * Shows Flux's own "Loading…" at the end of `into`, in the size of what came the last time. Added in API v1: feature-detect
   * before use. Call the returned function right after the real content took its place.
   */
  showLoading: (into: HTMLElement, at: string, label?: string) => () => void;
}

/** `cards`: parts of Flux's own interface a plugin may place; PluginHost supplies them (this file has no UI). */
export function makeApi(
  cards: Pick<PluginAPI['mesh'], 'placeBackhaul'> & Pick<PluginAPI, 'showLoading'> = { placeBackhaul: () => {}, showLoading: () => () => {} }
): PluginAPI {
  return {
    version: PLUGIN_API_VERSION,
    ubus: {
      call, uciGet, uciSet, uciAdd, uciDelete, uciApplyRollback,
      uciApply: () => applyWithVerifiedConfirm({}),
      applyVerified: (opts = {}) => applyWithVerifiedConfirm({
        ...(opts.configs !== undefined ? { configs: opts.configs } : {}),
        ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {})
      })
    },
    ap: { loadState: loadApState, applyWired: applyWiredAp },
    confirm: startRollbackConfirm,
    toast,
    ask,
    copy: { leaveNetwork: LEAVE_NETWORK },
    navigate: go,
    showLoading: cards.showLoading,
    getTheme: () => get(theme),
    mesh: {
      syncAdopted: () => autoSyncGatewayMesh(),
      // Loaded with the first question: the check is large and only the Mesh page asks.
      roamingHealth: async () => (await import('./audit')).readGatewayRoamingHealth(),
      fixRoaming: async (h, ids) => (await import('./audit')).fixGatewayRoamingHealth(h, ids),
      placeBackhaul: cards.placeBackhaul
    }
  };
}
