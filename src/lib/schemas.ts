// Runtime checks for router replies (Phase 4, valibot). Lenient by decision (2026-12-15):
// - only a wrong OVERALL shape fails (the reply is not an object), as UbusError UBUS_MALFORMED;
// - every field is optional and falls back when its type is wrong (a number sent as a string becomes
//   undefined, a bad list becomes []), so a harmless difference between OpenWrt builds never breaks a
//   screen. This is no stricter than the old `?.`/`typeof` code it replaces;
// - unknown fields are kept (looseObject).
import * as v from 'valibot';
import { UbusError, UBUS_MALFORMED, defaultUbusClient, type CallOptions, type UbusClient } from './ubus';

// ---- Lenient field helpers ---------------------------------------------------------------------
const isPlain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** A JSON object, not an array or a primitive (valibot's object schemas accept arrays). */
const plainObject = v.custom<Record<string, unknown>>(isPlain, 'expected an object');
/** Optional number; any other type reads as undefined. */
export const num = v.fallback(v.optional(v.number()), undefined);
/** Optional string; any other type reads as undefined. */
export const str = v.fallback(v.optional(v.string()), undefined);
/** Optional boolean; any other type reads as undefined. */
export const bool = v.fallback(v.optional(v.boolean()), undefined);
/** Field that may be missing: the transform gets the value (null when missing) and returns a safe one. */
function lenient<T>(f: (x: unknown) => T) {
  return v.optional(v.pipe(v.unknown(), v.transform(f)), null);
}
function entriesOf<S extends v.GenericSchema>(item: S, m: Record<string, unknown>) {
  const out: Record<string, v.InferOutput<S>> = {};
  for (const [k, x] of Object.entries(m)) {
    const r = v.safeParse(item, x);
    if (r.success) out[k] = r.output as v.InferOutput<S>;
  }
  return out;
}
/** Nested object (unknown fields kept); a missing or wrong-typed value reads as {} (all fields defaulted). */
export function obj<E extends v.ObjectEntries>(entries: E) {
  const schema = v.looseObject(entries);
  const empty = v.parse(schema, {}); // every field is optional, so {} always parses
  return lenient((x) => {
    const r = isPlain(x) ? v.safeParse(schema, x) : null;
    return r?.success ? r.output : empty;
  });
}
/** List; a missing or wrong-typed value reads as []. Items that don't match are dropped, not fatal. */
export function list<S extends v.GenericSchema>(item: S) {
  return lenient((x) =>
    Array.isArray(x)
      ? x.flatMap((i) => {
          const r = v.safeParse(item, i);
          return r.success ? [r.output as v.InferOutput<S>] : [];
        })
      : []
  );
}
/** Map keyed by name (e.g. device or radio name); a missing value reads as {}, bad entries are dropped. */
export function dict<S extends v.GenericSchema>(item: S) {
  return lenient((x) => (isPlain(x) ? entriesOf(item, x) : {}));
}
/** Top-level reply that is a map by name: must be an object; entries that don't match are dropped. */
export function dictReply<S extends v.GenericSchema>(item: S) {
  return v.pipe(
    plainObject,
    v.transform((m) => entriesOf(item, m))
  );
}
/** Top-level reply: an object (no data at all reads as {}). Anything else is MALFORMED. */
function reply<E extends v.ObjectEntries>(entries: E) {
  return v.pipe(plainObject, v.looseObject(entries));
}

// ---- UCI ---------------------------------------------------------------------------------------
/** One UCI section: metadata plus option values (string or list; read them with uciStr/uciList). */
export const UciSection = v.looseObject({ '.type': str, '.name': str, '.anonymous': bool, '.index': num });
export type UciSection = v.InferOutput<typeof UciSection>;
/** `uci get {config}`: all sections by name. */
export const UciConfigReply = reply({ values: dict(UciSection) });

/** A UCI option as a string ('' when missing; a list reads as its first item). */
export function uciStr(s: UciSection | undefined, key: string): string {
  const x = s?.[key];
  if (typeof x === 'string') return x;
  if (typeof x === 'number' || typeof x === 'boolean') return String(x);
  if (Array.isArray(x) && typeof x[0] === 'string') return x[0];
  return '';
}
/** A UCI option as a list (a single value reads as a one-item list). */
export function uciList(s: UciSection | undefined, key: string): string[] {
  const x = s?.[key];
  if (Array.isArray(x)) return x.filter((i): i is string => typeof i === 'string');
  if (typeof x === 'string') return x.split(/\s+/).filter(Boolean);
  return [];
}

// ---- network.interface / network.device ------------------------------------------------------
const Addr = v.looseObject({ address: str, mask: num });
const Route = v.looseObject({ target: str, mask: num, nexthop: str });
export const InterfaceStatus = v.looseObject({
  interface: str,
  up: bool,
  dynamic: bool,
  proto: str,
  device: str,
  l3_device: str,
  uptime: num,
  'ipv4-address': list(Addr),
  'ipv6-address': list(Addr),
  'ipv6-prefix-assignment': list(v.looseObject({ address: str, mask: num })),
  route: list(Route),
  'dns-server': list(v.string())
});
export type InterfaceStatus = v.InferOutput<typeof InterfaceStatus>;
export const InterfaceDump = reply({ interface: list(InterfaceStatus) });

const Stats = obj({ rx_bytes: num, tx_bytes: num, rx_packets: num, tx_packets: num, rx_errors: num, tx_errors: num });
export const DeviceStatus = v.looseObject({
  up: bool,
  carrier: bool,
  speed: str,
  type: str,
  devtype: str,
  macaddr: str,
  mtu: num,
  present: bool,
  'bridge-members': list(v.string()),
  statistics: Stats
});
export type DeviceStatus = v.InferOutput<typeof DeviceStatus>;
/** `network.device status` without a name: all devices by name. */
export const DeviceStatusMap = dictReply(DeviceStatus);

// ---- system --------------------------------------------------------------------------------------
export const BoardInfo = reply({
  model: str,
  board_name: str,
  hostname: str,
  kernel: str,
  release: obj({ version: str, target: str, distribution: str, description: str, revision: str })
});
const Space = obj({ total: num, used: num, free: num, avail: num });
export const SystemInfo = reply({
  uptime: num,
  localtime: num,
  load: list(v.number()),
  memory: obj({ total: num, free: num, available: num, shared: num, buffered: num, cached: num }),
  root: Space,
  tmp: Space
});

// ---- Wi-Fi ---------------------------------------------------------------------------------------
const WifiIface = v.looseObject({
  ifname: str,
  section: str,
  config: obj({ mode: str, ssid: str, network: list(v.string()) })
});
export const WirelessRadio = v.looseObject({
  up: bool,
  disabled: bool,
  config: obj({
    band: str,
    hwmode: str,
    channel: v.fallback(v.optional(v.union([v.string(), v.number()])), undefined),
    htmode: str
  }),
  interfaces: list(WifiIface)
});
export type WirelessRadio = v.InferOutput<typeof WirelessRadio>;
/** `network.wireless status`: radios by name. */
export const WirelessStatus = dictReply(WirelessRadio);
/** `hostapd.<ifname> get_clients`. */
export const HostapdClients = reply({
  freq: num,
  clients: dict(
    v.looseObject({
      assoc: bool,
      signal: num,
      bytes: obj({ rx: num, tx: num }),
      rate: obj({ rx: num, tx: num }),
      connected_time: num
    })
  )
});
/** Number, or a string that is one (rpcd builds differ); anything else reads as undefined. */
export const numish = lenient((x) => {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN;
  return Number.isFinite(n) ? n : undefined;
});
/** `iwinfo freqlist`. `restricted` is left unknown: callers test it for truthiness, as before. */
export const IwinfoFreqlist = reply({
  results: list(
    v.looseObject({ channel: v.fallback(v.optional(v.union([v.string(), v.number()])), undefined), mhz: numish })
  )
});
/** `iwinfo txpowerlist`: rows stay raw; `parseTxpowerList` checks each one. */
export const IwinfoTxpowerList = reply({ results: list(v.unknown()) });
/** `iwinfo info` (only the fields Flux reads). */
export const IwinfoInfo = reply({
  channel: numish,
  txpower: numish,
  hwmodes: list(v.string()),
  htmodes: list(v.string())
});
/** `iwinfo htmodes`. */
export const IwinfoHtmodes = reply({ htmodes: list(v.string()) });
/** `iwinfo hwmodes`. */
export const IwinfoHwmodes = reply({ hwmodes: list(v.string()) });
/** `iwinfo countrylist`. */
export const IwinfoCountrylist = reply({ results: list(v.looseObject({ iso3166: str, country: str })) });
/** `iwinfo assoclist`. */
export const IwinfoAssoclist = reply({
  results: list(v.looseObject({ mac: str, signal: num, inactive: num, rx: obj({ rate: num }), tx: obj({ rate: num }) }))
});

// ---- Hosts, leases, files, logs, exec -----------------------------------------------------------
/** `luci-rpc getHostHints`: by MAC. */
export const HostHints = dictReply(v.looseObject({ name: str, ipaddrs: list(v.string()), ip6addrs: list(v.string()) }));
export const DhcpLeases = reply({
  dhcp_leases: list(v.looseObject({ macaddr: str, ipaddr: str, hostname: str, expires: num })),
  dhcp6_leases: list(
    v.looseObject({ macaddr: str, ip6addr: str, ip6addrs: list(v.string()), hostname: str, expires: num })
  )
});
/** `file.read`. */
export const FileReadReply = reply({ data: v.fallback(v.optional(v.string(), ''), '') });
/** `log.read`. */
export const LogRead = reply({ log: list(v.looseObject({ msg: str, time: num, priority: num, source: num })) });
/** `file.exec`: `code` stays optional on purpose; a reply without a numeric code is not success (C-75). */
export const ExecReply = reply({
  code: num,
  stdout: v.fallback(v.optional(v.string(), ''), ''),
  stderr: v.fallback(v.optional(v.string(), ''), '')
});

// ---- Checking ------------------------------------------------------------------------------------
/** Check a reply against a schema; `what` names the call in the error (e.g. "network.interface.dump"). */
export function parseReply<S extends v.GenericSchema>(schema: S, raw: unknown, what: string): v.InferOutput<S> {
  // rpcd answers some calls with no data at all: treat that as an empty object, not a bad shape.
  const r = v.safeParse(schema, raw ?? {});
  if (r.success) return r.output;
  const issue = r.issues[0];
  const at = issue ? v.getDotPath(issue) : null;
  throw new UbusError(
    UBUS_MALFORMED,
    `Unexpected reply from the router (${what}${at ? `: ${at}` : ''}). Try again; if it persists, this OpenWrt build may not be supported.`
  );
}

/** `client.call` plus a schema check of the reply. */
export async function callChecked<S extends v.GenericSchema>(
  schema: S,
  object: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: CallOptions = {},
  client: UbusClient = defaultUbusClient
): Promise<v.InferOutput<S>> {
  return parseReply(schema, await client.call<unknown>(object, method, params, opts), `${object}.${method}`);
}

/** Checked `uci get {config}`: sections by name. NOT_FOUND (missing config) still throws; callers decide. */
export async function getUciConfig(
  config: string,
  client: UbusClient = defaultUbusClient
): Promise<Record<string, UciSection>> {
  return (await callChecked(UciConfigReply, 'uci', 'get', { config }, {}, client)).values;
}
