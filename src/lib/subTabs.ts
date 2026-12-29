// Tabs inside a page live in the address (#local-network/active-leases, #wi-fi-mesh/main-wi-fi/5ghz/ssid-2), so Back, Forward, reload
// and bookmarks return to the exact view. A page reads its open tab from `subPath` and switches with `goSub`
// (stores.ts); it keeps no copy of its own. These helpers turn an address part into a tab that exists.

/** The wanted tab when the page has it, else the default (the first one). */
export function pickTab<T extends string>(want: string | undefined, ids: readonly T[], fallback: T = ids[0]!): T {
  return ids.find((id) => id === want) ?? fallback; // ids is never empty: every caller lists its own tabs
}

const bandSlug = (label: string): string => label.toLowerCase().replace(/[^a-z0-9.]+/g, '');

/** Address part of each radio: "2.4 GHz" is 2.4ghz; a second radio on the same band gets -2. */
export function bandSlugs(labels: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const slug = bandSlug(label);
    const n = (seen.get(slug) ?? 0) + 1;
    seen.set(slug, n);
    return n === 1 ? slug : `${slug}-${n}`;
  });
}

/** Networks of one band by position (a name may hold anything and may change). The first one needs no part. */
export const ssidPart = (index: number): string[] => (index > 0 ? [`ssid-${index + 1}`] : []);

export function ssidIndex(part: string | undefined, count: number): number {
  const n = Number(/^ssid-(\d{1,3})$/.exec(part ?? '')?.[1] ?? 1);
  return n >= 1 && n <= count ? n - 1 : 0;
}
