// A snapshot of another router model: what belongs to the hardware (ports, switch, radios, LEDs) stays as it is on
// this router; everything else comes from the snapshot, moved to the ports and radios that exist here.
import type { UciSection } from './schemas';
import type { UciFileSection } from './uciText';

type Current = Record<string, UciSection>;
const HARDWARE: Record<string, string[]> = {
  network: ['bridge-vlan', 'switch', 'switch_vlan', 'switch_port'],
  wireless: ['wifi-device'],
  system: ['led']
};
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const words = (v: unknown) => (Array.isArray(v) ? v.map(String) : text(v).split(/\s+/).filter(Boolean));

function asFile([name, s]: [string, UciSection]): UciFileSection {
  const values: UciFileSection['values'] = {};
  for (const [k, v] of Object.entries(s))
    if (!k.startsWith('.') && (typeof v === 'string' || Array.isArray(v))) values[k] = v as string | string[];
  return { type: s['.type'] ?? '', name: s['.anonymous'] === true ? undefined : name, values };
}

/** Takes the `mine` sections of this router in place of the ones of the snapshot, where the first of those stood. */
function swap(old: UciFileSection[], mine: UciFileSection[], isHardware: (s: UciFileSection) => boolean) {
  const at = old.findIndex(isHardware);
  const rest = old.filter((s) => !isHardware(s));
  const pos = at < 0 ? rest.length : old.slice(0, at).filter((s) => !isHardware(s)).length;
  return [...rest.slice(0, pos), ...mine, ...rest.slice(pos)];
}

const setOrDrop = (s: UciFileSection, key: string, value: unknown): UciFileSection => {
  const { [key]: _old, ...values } = s.values;
  const v = Array.isArray(value) ? value.map(String) : text(value);
  return { ...s, values: v.length ? { ...values, [key]: v } : values };
};

function fitNetwork(old: UciFileSection[], here: UciFileSection[]): UciFileSection[] {
  const portsOf = (s: UciFileSection) => words(s.values.ports);
  const devices = here.filter((s) => s.type === 'device');
  const mine = new Set(
    devices.filter((s) => s.values.type !== 'bridge' || portsOf(s).length).map((s) => s.values.name)
  );
  const known = new Set(
    here.flatMap((s) => [...portsOf(s), ...words(s.values.device), ...words(s.values.ifname), ...words(s.values.name)])
  );
  // Bridges without ports (guest Wi-Fi, segments) are no hardware: they come from the snapshot.
  const own = (s: UciFileSection) =>
    HARDWARE.network!.includes(s.type) ||
    (s.type === 'device' && (mine.has(s.values.name!) || s.values.type !== 'bridge'));
  const kept = here.filter(
    (s) => HARDWARE.network!.includes(s.type) || (s.type === 'device' && mine.has(s.values.name))
  );
  const bridges = new Set(
    old.filter((s) => s.type === 'device' && s.values.type === 'bridge').map((s) => text(s.values.name))
  );
  return swap(old, kept, own).map((s) => {
    if (kept.includes(s)) return s;
    if (s.type === 'device')
      return s.values.ports
        ? setOrDrop(
            s,
            'ports',
            portsOf(s).filter((p) => known.has(p))
          )
        : s;
    if (s.type !== 'interface') return s;
    const live = here.find((h) => h.type === 'interface' && h.name === s.name);
    return ['device', 'ifname'].reduce((sec, key) => {
      const dev = text(sec.values[key]);
      if (live) return setOrDrop(sec, key, live.values[key]);
      return !dev || dev.startsWith('@') || known.has(dev) || bridges.has(dev) ? sec : setOrDrop(sec, key, '');
    }, s);
  });
}

function bandOf(radio: UciFileSection): string {
  const band = text(radio.values.band);
  if (band) return band;
  const mode = text(radio.values.hwmode);
  return !mode ? '' : mode.includes('a') ? '5g' : '2g';
}

function fitWireless(old: UciFileSection[], here: UciFileSection[]): UciFileSection[] {
  const isRadio = (s: UciFileSection) => s.type === 'wifi-device';
  const radios = here.filter(isRadio);
  const target = new Map<string, string>();
  for (const r of old.filter(isRadio)) {
    const same = radios.find((x) => bandOf(r) !== '' && bandOf(x) === bandOf(r));
    if (r.name && same?.name) target.set(r.name, same.name);
  }
  // A network of a band this router does not have is left out.
  const fits = old.flatMap((s) => {
    if (s.type !== 'wifi-iface') return [s];
    const radio = target.get(text(s.values.device));
    return radio ? [setOrDrop(s, 'device', radio)] : [];
  });
  return swap(fits, radios, isRadio);
}

/** `old`: the sections of the snapshot for `config`; `current`: the ones of this router. */
export function fitOtherModel(config: string, old: UciFileSection[], current: Current): UciFileSection[] {
  if (!(config in HARDWARE)) return old;
  const here = Object.entries(current)
    .sort(([, a], [, b]) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
    .map(asFile);
  if (config === 'network') return fitNetwork(old, here);
  if (config === 'wireless') return fitWireless(old, here);
  const isLed = (s: UciFileSection) => HARDWARE.system!.includes(s.type);
  return swap(old, here.filter(isLed), isLed);
}
