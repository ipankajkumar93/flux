// Short firmware label for the top bar: "OpenWrt 25.12.6 r33311-981c978eff" -> "OpenWrt 25.12.6".
// Version-agnostic: cuts after the first dotted version token (25.12.6, 30.99.99, 24.10.0-rc2);
// a SNAPSHOT build keeps "OpenWrt SNAPSHOT"; anything unrecognised is shown in full.

const VERSION_TOKEN = /^v?\d+(\.\d+)+(-rc\d+)?$/i;

export function shortFirmware(full: string): string {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  const i = tokens.findIndex((t) => VERSION_TOKEN.test(t) || t.toUpperCase() === 'SNAPSHOT');
  return i >= 0 ? tokens.slice(0, i + 1).join(' ') : full.trim();
}
