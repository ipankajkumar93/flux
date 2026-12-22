// Runtime plugin registry. Plugins are self-contained ES modules discovered
// from plugins/index.json and loaded with dynamic import(), so installing a
// plugin package (which drops files under /www/flux/plugins/) enriches
// the UI without rebuilding the core. LuCI-style, but framework-agnostic.
import { writable } from 'svelte/store';
import { HUBS, type NavGroup, type NavItem } from './nav';
import type { PluginAPI } from './pluginApi';

export interface FluxPlugin {
  id: string;               // unique route id, e.g. 'ping'
  title: string;            // nav label / page title
  icon?: string;            // sprite id (e.g. 'i-plugin'); defaults to i-plugin
  group?: string;           // nav group label; defaults to 'Plugins'
  order?: number;           // sort hint
  mount: (container: HTMLElement, api: PluginAPI) => void | (() => void);
  commands?: { label: string; run: () => void }[]; // command-palette entries
}

export const plugins = writable<FluxPlugin[]>([]);

const BASE = 'plugins/';

/** plugins/index.json (untrusted: fields unchecked). */
interface PluginEntry {
  entry?: string;
  v?: string;
}
interface PluginManifest {
  plugins?: unknown;
  v?: string;
}

export async function loadPlugins(): Promise<void> {
  let manifest: PluginManifest | null;
  try {
    const res = await fetch(BASE + 'index.json', { cache: 'no-store' });
    if (!res.ok) return; // no plugins installed — fine
    manifest = (await res.json()) as PluginManifest | null;
  } catch {
    return;
  }
  const entries: (string | PluginEntry | null)[] = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
  const loaded: FluxPlugin[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const entry = typeof e === 'string' ? e : e?.entry;
    if (!entry) continue;
    try {
      const urlObj = new URL(BASE + entry, document.baseURI);
      const ver = (typeof e === 'object' && e?.v) || manifest?.v || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '');
      if (ver) urlObj.searchParams.set('v', String(ver));
      const mod = await import(/* @vite-ignore */ urlObj.href);
      const p: FluxPlugin = mod.default ?? mod.plugin;
      if (p && typeof p.id === 'string' && typeof p.mount === 'function' && !seen.has(p.id)) {
        seen.add(p.id);
        loaded.push(p);
      } else {
        console.warn('[flux] invalid or duplicate plugin:', entry);
      }
    } catch (err) {
      console.warn('[flux] plugin failed to load:', entry, err);
    }
  }
  loaded.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  plugins.set(loaded);
}

/** Merge plugin-contributed items into the core navigation, skipping plugins hosted in core hub tabs. */
export function buildNav(core: NavGroup[], plugs: FluxPlugin[]): NavGroup[] {
  if (!plugs.length) return core;
  const embeddedIds = new Set(Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.id)));
  const groups: NavGroup[] = core.map((g) => ({ label: g.label, items: [...g.items] }));
  for (const p of plugs) {
    if (embeddedIds.has(p.id)) continue;
    const label = p.group || 'Plugins';
    const item: NavItem = { id: p.id, label: p.title, icon: p.icon?.startsWith('i-') ? p.icon : 'i-plugin' };
    const g = groups.find((x) => x.label === label);
    if (g) g.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}
