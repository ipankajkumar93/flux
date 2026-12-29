// THE list of what the eye button in the top bar hides, for the whole of Flux (user decision 2026-12-29).
//
// To hide something new, add it HERE and nowhere else:
//  1. It comes from the router under its own field name (`imei: "…"`)  -> add the name to PRIVATE_FIELDS.
//  2. It is the `name` or `description` of a kind of object           -> add that kind to NAMED_OBJECTS.
//  3. It can be recognised by its shape anywhere (an address, a key)   -> add a pattern to PRIVATE_PATTERNS.
//  4. It is a picture (a QR code)                                      -> put `data-private-content` on its element.
//  5. It is shown shortened or reworked, so its text no longer matches   -> put `data-private-always` on its element.
//  6. It is a plain number that says something about the home (a device count, an uptime)
//                                                                       -> show it with <PrivateNumbers text={…} />.
//     In a drawing (SVG) a blur looks bad: show dots while $privacyHidden instead (OverviewTopology.svelte).
// Otherwise screens need no code of their own: every text, field and tooltip is checked against this list (privacyScreen.ts).
// Add an example to tests/privacy.test.ts with it.

/** Fields of any router reply or setting whose value is hidden wherever it is shown. */
export const PRIVATE_FIELDS: Record<string, readonly string[]> = {
  'Wi-Fi names, own and nearby': ['ssid', 'ssid_names', 'bssid'],
  'Device and router names': ['hostname'],
  'Router model (the name in the top bar)': ['model', 'from_model', 'board_name'],
  'Account names (internet, Dynamic DNS)': ['username', 'email'],
  'Own internet addresses (domains)': ['domain', 'lookup_host', 'ddns_domain', 'endpoint_host'],
  'MAC addresses and device ids': ['mac', 'macaddr', 'duid', 'serial', 'serial_number', 'imei', 'imsi', 'iccid'],
  'Internet provider': ['isp']
};

/** Objects whose `name` / `description` is private: those with one of these fields, or of one of these UCI types. */
export const NAMED_OBJECTS = {
  withField: ['mac', 'macaddr', 'public_key'],
  ofType: ['host', 'person']
} as const;

/**
 * Recognised by shape in any text. Every address counts, home ones too: IP address, router address, gateway, DNS
 * server, subnet, subnet mask and DHCP range are all hidden (user decision 2026-12-29).
 */
export const PRIVATE_PATTERNS: Record<string, RegExp> = {
  'IPv4 address, subnet, mask or range':
    /(?<![\w.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?!\w|\.\d)/,
  // The fixed part in front of a field for the last number ("192.168.1."), only when it stands alone.
  'Start of an IPv4 address': /^\s*(?:\d{1,3}\.){3}\s*$/,
  // At least five groups or a "::", so a time (12:30:45) is not an address.
  'IPv6 address or prefix':
    /(?<![\w:])(?=[0-9a-f:]*(?:[0-9a-f]::|::[0-9a-f]|(?:[0-9a-f]{1,4}:){4}))[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,8}(?![\w:])/i,
  'MAC address': /(?<![\w:-])[0-9a-f]{2}([:-])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4}(?![\w:-])/i,
  'WireGuard key': /(?<![\w+/])[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=(?![\w=])/,
  'SSH key': /\bAAAA[A-Za-z0-9+/]{20,}/
};

/** Names that say nothing about anyone. Hiding them would blur ordinary words all over the app. */
export const COMMON_NAMES: readonly string[] = [
  'openwrt',
  'flux',
  'luci',
  'root',
  'admin',
  'user',
  'localhost',
  'lan',
  'wan',
  'wan6',
  'local',
  'localdomain',
  'home',
  'home.arpa',
  'guest',
  'iot',
  'router',
  'gateway',
  'beacon',
  'wifi',
  'wi-fi',
  'mesh',
  'network',
  'internet',
  'phone',
  'laptop',
  'tablet',
  'printer',
  'camera',
  'desktop',
  'tv',
  'unknown',
  'none',
  'default',
  'on',
  'off'
];
