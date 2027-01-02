// Runtime checks for router replies (Phase 4, valibot). Lenient by decision (2026-12-15):
// - only a wrong OVERALL shape fails (the reply is not an object), as UbusError UBUS_MALFORMED;
// - every field is optional and falls back when its type is wrong (a number sent as a string becomes
//   undefined, a bad list becomes []), so a harmless difference between OpenWrt builds never breaks a
//   screen. This is no stricter than the old `?.`/`typeof` code it replaces;
// - unknown fields are kept (looseObject).
import * as v from 'valibot';
import { withoutRouterLinks } from './routerLinks';
import { UbusError, UBUS_MALFORMED, defaultUbusClient, readUci, type BatchResult, type CallOptions, type UbusClient } from './ubus';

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
/** Number, or a string that is one (rpcd builds differ); anything else reads as undefined. */
export const numish = lenient((x) => {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN;
  return Number.isFinite(n) ? n : undefined;
});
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
/** List whose presence matters (e.g. `bridge-members` marks a bridge): missing or wrong-typed reads as undefined. */
export function optList<S extends v.GenericSchema>(item: S) {
  const inner = list(item);
  return lenient((x) => (Array.isArray(x) ? v.parse(inner, x) : undefined));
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
/** `uci get {config}`: really all sections by name. For copies and restores; everything else uses the next one. */
export const UciWholeConfigReply = reply({ values: dict(UciSection) });
/**
 * `uci get {config}`: all sections by name, without the hidden links between routers (routerLinks.ts), so
 * no screen can list, count, sync or delete them by accident.
 */
export const UciConfigReply = v.pipe(
  UciWholeConfigReply,
  v.transform((r) => ({ ...r, values: withoutRouterLinks(r.values) }))
);
/** `uci get {config, section, option}`: string or list, left unknown (read it with optStr/optList). */
export const UciOptionReply = reply({ value: v.optional(v.unknown()) });
/** `uci get {config, section}`: that section's options ({} when the reply carries none). */
export const UciSectionReply = reply({
  values: obj({ '.type': str, '.name': str, '.anonymous': bool, '.index': num })
});

/** A UCI option as a string ('' when missing; a list reads as its first item). */
export function uciStr(s: UciSection | undefined, key: string): string {
  const x = s?.[key];
  if (typeof x === 'string') return x;
  if (typeof x === 'number' || typeof x === 'boolean') return String(x);
  if (Array.isArray(x) && typeof x[0] === 'string') return x[0];
  return '';
}
/** A raw option value as text, or `def` when it is not set (null/undefined). */
export function optStr(x: unknown, def = ''): string {
  return x == null ? def : String(x);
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
const Route = v.looseObject({ target: str, mask: num, nexthop: str, metric: num });
export const InterfaceStatus = v.looseObject({
  interface: str,
  up: bool,
  /** false with errors[NO_DEVICE] when netifd lost the interface's device (HIL HW-22, VERIFIED 25.12.7). */
  available: bool,
  autostart: bool,
  dynamic: bool,
  proto: str,
  device: str,
  l3_device: str,
  uptime: num,
  'ipv4-address': list(Addr),
  'ipv6-address': list(Addr),
  /** On the uplink: the ranges of the provider, and what each network took of them. */
  'ipv6-prefix': list(v.looseObject({ address: str, mask: num, assigned: dict(Addr) })),
  'ipv6-prefix-assignment': list(v.looseObject({ address: str, mask: num })),
  route: list(Route),
  'dns-server': list(v.string())
});
export type InterfaceStatus = v.InferOutput<typeof InterfaceStatus>;
export const InterfaceDump = reply({ interface: list(InterfaceStatus) });
export type InterfaceDump = v.InferOutput<typeof InterfaceDump>;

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
  'bridge-members': optList(v.string()),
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
  release: obj({ version: str, target: str, distribution: str, description: str, revision: str, builddate: numish })
});
const Space = obj({ total: num, used: num, free: num, avail: num });
export const SystemInfo = reply({
  uptime: num,
  localtime: num,
  load: list(v.number()),
  memory: obj({ total: num, free: num, available: num, shared: num, buffered: num, cached: num }),
  root: Space,
  tmp: Space,
  storage: obj({ free: num })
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
  phy: str,
  channel: numish,
  txpower: numish,
  /** What the radio runs now, e.g. "HE20" while UCI asks HE40 (2.4 GHz 20/40 coexistence; HIL HW-10). */
  htmode: str,
  hwmodes: list(v.string()),
  htmodes: list(v.string())
});
/** `iwinfo htmodes`. */
export const IwinfoHtmodes = reply({ htmodes: list(v.string()) });
/** `iwinfo hwmodes`. */
export const IwinfoHwmodes = reply({ hwmodes: list(v.string()) });
/** `iwinfo countrylist`. */
export const IwinfoCountrylist = reply({ results: list(v.looseObject({ iso3166: str, country: str })) });
/** `iwinfo scan`: `encryption` keeps its other fields (authentication, ciphers) for the caller. */
export const IwinfoScan = reply({
  results: list(
    v.looseObject({ ssid: str, bssid: str, channel: numish, signal: numish, encryption: obj({}) })
  )
});
/** `iwinfo assoclist`. */
export const IwinfoAssoclist = reply({
  results: list(v.looseObject({ mac: str, signal: num, inactive: num, rx: obj({ rate: num }), tx: obj({ rate: num }) }))
});

// ---- Flux mesh ----------------------------------------------------------------------------------
/** `flux.mesh status` (fields Flux reads; the rest stay unknown). */
export const MeshStatus = reply({
  role: str,
  mode: str,
  mesh_id: str,
  profile_rev: str,
  gateway_ip: str,
  hostname: str,
  /** Adopted AP: the Gateway's Guest/IoT Wi-Fi here, "guest:ok iot:blocked"; missing from an older flux-mesh. */
  nets: str,
  /** True while a fresh rpcd rollback snapshot exists (COMBO-07: block cross-tab AP sync until kept/reverted). */
  rollback_pending: bool
});
/** `flux.mesh info`: steering daemons present (`usteer`/`dawn` truthy) and running. */
export const MeshInfo = reply({ usteer_active: bool, dawn_active: bool, wnm: bool, erase_on_leave: bool });
/** `flux.mesh sync_wifi` / `leave` and similar actions: `ok` stays unknown (callers test it exactly). */
export const MeshActionReply = reply({ message: str, note: str, profile_rev: str, restored: bool, erased: bool });
/** `flux.mesh save_snapshot`: `ok` stays unknown (false or 0 both mean failure). */
export const MeshSnapshotReply = reply({ message: str });
/** `flux.mesh nodes` (fields Flux reads; the rest stay unknown). */
export const MeshNode = v.looseObject({
  ip: str,
  name: str,
  hostname: str,
  mac: str,
  role: str,
  mode: str,
  self: bool,
  flux_version: str,
  backhaul: str,
  signal: v.fallback(v.optional(v.union([v.string(), v.number()])), undefined),
  profile_rev: str,
  /** Proof of membership: yes, no or old; missing from a Gateway whose flux-mesh cannot pair. */
  paired: v.fallback(v.optional(v.string()), undefined)
});
export type MeshNode = v.InferOutput<typeof MeshNode>;
export const MeshNodes = reply({ nodes: list(MeshNode) });

// ---- luci-rpc / rc -----------------------------------------------------------------------------
/** `luci-rpc getBoardJSON` (board.json; only the WAN device is read here). */
export const BoardJson = reply({
  network: obj({ wan: obj({ device: str }) }),
  led: dict(v.looseObject({ sysfs: str, name: str }))
});
/** `luci getTimezones`: zones by name. */
export const Timezones = dictReply(v.looseObject({ tzstring: str }));
/** `rc list`: init scripts by name. */
export const RcList = dictReply(v.looseObject({ enabled: bool, running: bool, start: num }));
/** `service list`: procd services by name (only whether they have instances is read). */
export const ServiceList = dictReply(v.looseObject({ instances: dict(v.unknown()) }));

// ---- flux.history (openwrt/files/usr/libexec/rpcd/flux.history, U-TD2) ---------------------------
const HistoryMeta = v.looseObject({ id: str, ts: num, user: str, page: str, kind: str });
/** `flux.history list`: entries newest first, config names only. */
export const HistoryList = reply({ entries: list(v.looseObject({ ...HistoryMeta.entries, configs: list(v.string()) })) });
/** `flux.history get {id}`: the entry and each config's file text before and after. */
export const HistoryGet = reply({
  ok: bool,
  error: str,
  entry: v.fallback(v.optional(HistoryMeta), undefined),
  configs: list(v.looseObject({ name: str, before: str, after: str }))
});
/** `flux.history begin` / `record` acknowledgement. */
export const HistoryAck = reply({ ok: bool, error: str, outside: num, id: v.fallback(v.optional(v.nullable(v.string())), undefined) });

// ---- flux.monitor (openwrt/files/usr/libexec/rpcd/flux.monitor) --------------------------------
// Flags (persistFlash, tools.*, running, reachable, probeDown) stay unknown: the UI reads them by
// truthiness, as it always did. Speed results and events are checked by normSpeed/normEvent.
const MonitorJob = obj({ phase: str, ok: bool, error: str, ts: numish });
export const MonitorCapabilities = reply({
  available: v.optional(v.unknown()),
  tools: obj({}),
  preferredBackend: v.fallback(v.nullable(v.picklist(['netperf', 'http', 'iperf3', 'cli'])), null),
  config: obj({
    probeIntervalMin: numish,
    probeTarget: str,
    speedBackend: v.fallback(v.picklist(['auto', 'netperf', 'http', 'iperf3', 'cli']), 'auto'),
    iperfServer: str,
    speedCron: v.fallback(v.picklist(['off', 'hourly', 'every6h', 'every12h', 'daily', 'weekly']), 'off'),
    speedCronTime: str
  }),
  /** Wi-Fi networks each radio can run at once, by phy name; empty without Wi-Fi or on an older helper. */
  apLimits: v.fallback(v.optional(v.record(v.string(), v.pipe(v.number(), v.integer(), v.minValue(1))), {}), {}),
  /** Flow offloading as the firewall loaded it; null on an older helper. */
  offload: v.fallback(v.nullable(v.picklist(['hardware', 'software', 'off'])), null),
  /** True when SQM reports an active shaping state file (/var/run/sqm/*.state). */
  sqmActive: bool
});
export const MonitorStatus = reply({
  available: v.optional(v.unknown()),
  eventsOrdered: bool,
  events: list(v.unknown()),
  results: list(v.unknown()),
  job: MonitorJob,
  probeDownSince: numish
});
export const MonitorSpeedJob = reply({ phase: str, ok: bool, error: str, ts: numish });
export const MonitorProbe = reply({ target: str, latencyMs: numish, ts: numish });
export const MonitorAction = reply({ error: str });
/** `flux.monitor thermal`: every thermal zone + hwmon temperature on the router, in millidegrees C. */
export const MonitorThermal = reply({
  sensors: list(
    v.looseObject({
      kind: v.fallback(v.optional(v.picklist(['thermal', 'hwmon']), 'hwmon'), 'hwmon'),
      id: v.fallback(v.optional(v.string(), ''), ''),
      label: v.fallback(v.optional(v.string(), ''), ''),
      milliC: v.pipe(v.number(), v.finite())
    })
  )
});
/** `flux.monitor dhcp_servers`: who else hands out addresses on the networks this router serves (LAN-06). */
export const MonitorDhcpServers = reply({
  servers: list(v.looseObject({ network: v.pipe(v.string(), v.minLength(1)), ip: v.pipe(v.string(), v.ipv4()) }))
});
export type ThermalSensor = v.InferOutput<typeof MonitorThermal>['sensors'][number];

// ---- flux.clients -----------------------------------------------------------------------------
/** `flux.clients get` (openwrt/files/usr/libexec/rpcd/flux.clients): netlink neighbours and bridge FDB. */
export const FluxClients = reply({
  available: v.fallback(v.optional(v.boolean(), false), false),
  neighbors: list(
    v.object({
      ip: v.string(),
      mac: v.string(),
      dev: v.fallback(v.optional(v.string(), ''), ''),
      nud: v.fallback(v.optional(v.picklist(['reachable', 'stale', 'permanent', 'other']), 'other'), 'other')
    })
  ),
  fdb: list(v.object({ mac: v.string(), dev: v.fallback(v.optional(v.string(), ''), ''), master: str, local: bool })),
  /** Wi-Fi devices on the access points (from the roaming service); missing on a router without it. */
  ap_wifi: list(v.object({ mac: v.string(), ap: v.string(), freq: num, signal: num })),
  /** Seen on the Wi-Fi of one of the routers before, on none of them right now (it is just moving, or gone). */
  wifi_seen: list(v.string())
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
/** `file.list`: directory entries (name + type only). */
export const FileList = reply({ entries: list(v.looseObject({ name: str, type: str })) });
/** `file.stat` (only presence fields are read). */
export const FileStat = reply({ type: str, size: num, inode: num });
/** `luci getUnixtime` / `getLocaltime` / `system info`: whichever clock fields are present. */
export const ClockReply = reply({ unixtime: numish, result: numish, localtime: numish });
/** `uci changes`: staged changes by config. */
export const UciChanges = reply({ changes: dict(list(v.unknown())) });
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

/** A reply checked against a schema, or null when it has the wrong shape (for "no data" fallbacks). */
export function parseOrNull<S extends v.GenericSchema>(schema: S, raw: unknown): v.InferOutput<S> | null {
  const r = v.safeParse(schema, raw ?? {});
  return r.success ? r.output : null;
}

/** One `callBatch` entry checked against a schema: null when the call failed or the reply has the wrong shape. */
export function batchReply<S extends v.GenericSchema>(
  r: BatchResult | undefined,
  schema: S,
  what: string
): v.InferOutput<S> | null {
  if (!r?.ok) return null;
  try {
    return parseReply(schema, r.data, what);
  } catch {
    return null;
  }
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

async function callUciGet<S extends v.GenericSchema>(
  schema: S,
  args: { config: string; section?: string; option?: string },
  client: UbusClient
): Promise<v.InferOutput<S>> {
  return parseReply(schema, await readUci((object, method, params) => client.call(object, method, params), args), `uci.get ${args.config}`);
}

/** Checked `uci get {config, section}`: the section's options. NOT_FOUND (missing section) still throws. */
export async function getUciSection(
  config: string,
  section: string,
  client: UbusClient = defaultUbusClient
): Promise<UciSection> {
  return (await callUciGet(UciSectionReply, { config, section }, client)).values;
}

/** Checked `uci get {config, section, option}`: the raw value (undefined when unset). Errors still throw. */
export async function getUciOption(
  config: string,
  section: string,
  option: string,
  client: UbusClient = defaultUbusClient
): Promise<unknown> {
  return (await callUciGet(UciOptionReply, { config, section, option }, client)).value;
}

/** Checked `file.read`: the file text ('' when the reply carries none). Errors (e.g. NOT_FOUND) still throw. */
export async function readFileText(
  path: string,
  client: UbusClient = defaultUbusClient,
  opts: CallOptions = {}
): Promise<string> {
  return (await callChecked(FileReadReply, 'file', 'read', { path }, opts, client)).data;
}

/**
 * The text of a file, '' when it does not exist. Any other failure is thrown: an editor that shows '' for a file it
 * could not read erases it with the next Save.
 */
export async function readFileOrEmpty(path: string, client: UbusClient = defaultUbusClient): Promise<string> {
  return readFileText(path, client).catch((e: unknown) => {
    if (e instanceof UbusError && e.code === 4) return '';
    throw e;
  });
}

/** Empty config, for `.catch(noUci)` where a failed read means "no sections". */
export const noUci = (): Record<string, UciSection> => ({});

/**
 * Empty config only when the config file does not exist (ubus NOT_FOUND); every other failure
 * (timeout, expired session, ACL) is rethrown. Use before a write: a failed read must never be
 * mistaken for "nothing there yet", or the write would duplicate or drop sections.
 */
export function noUciIfMissing(e: unknown): Record<string, UciSection> {
  if (e instanceof UbusError && e.code === 4) return {};
  throw e;
}

/** Checked `uci get {config}`: sections by name. NOT_FOUND (missing config) still throws; callers decide. */
export async function getUciConfig(
  config: string,
  client: UbusClient = defaultUbusClient
): Promise<Record<string, UciSection>> {
  return (await callUciGet(UciConfigReply, { config }, client)).values;
}
/** The same with the hidden links between routers: for restoring a saved copy and for Wireless Backhaul itself. */
export async function getWholeUciConfig(
  config: string,
  client: UbusClient = defaultUbusClient
): Promise<Record<string, UciSection>> {
  return (await callUciGet(UciWholeConfigReply, { config }, client)).values;
}

/** `flux.ddns status` (DDNS-01 / DDNS-02): sanitized per-service status without raw URLs or secrets. */
export const DdnsStatusEntry = v.looseObject({
  state: str,
  lastIp: str,
  lastUpdate: str,
  error: str
});
export const DdnsStatusReply = reply({
  services: v.optional(v.record(v.string(), DdnsStatusEntry))
});
