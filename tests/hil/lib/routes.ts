// Every route Flux offers, taken from the app's own navigation (so a new page is tested automatically).
import { HUBS, QUICK_PAGES, nav } from '../../../src/lib/nav';

const sidebar = nav.flatMap((g) => g.items.map((i) => i.id));
const hubTabs = Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.id));
/** Sidebar pages first (hubs open their default tab), then every hub tab and quick page once. */
export const ALL_ROUTES: string[] = [...new Set([...sidebar, ...hubTabs, ...QUICK_PAGES.map((p) => p.id)])];
