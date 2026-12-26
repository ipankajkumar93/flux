// The hidden Wi-Fi networks that link Flux routers to each other (Wireless Backhaul). Their section names are
// reserved in /etc/config/wireless; flux.mesh and auto-channel.uc on the router leave the same names alone.
export const LINK_SECTIONS = ['flux_bh_ap', 'flux_bh_ap2', 'flux_bh_sta', 'flux_bh_sta2'] as const;

export const isRouterLink = (section: unknown): boolean =>
  typeof section === 'string' && section.startsWith('flux_bh_');

/** The same sections without the links (the same object when there are none). */
export function withoutRouterLinks<T>(sections: Record<string, T>): Record<string, T> {
  if (!Object.keys(sections).some(isRouterLink)) return sections;
  return Object.fromEntries(Object.entries(sections).filter(([name]) => !isRouterLink(name)));
}
