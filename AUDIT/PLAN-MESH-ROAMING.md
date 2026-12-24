# PLAN: Mesh Wi-Fi roaming tuning (user request 2026-12-24; starts after Phase 7's 3 modes are done)

Goal: devices move between the Gateway and Adopted APs to the strongest router without the user noticing.
Each roaming knob gets 3 presets plus a 4th Custom value, in the same segmented style as today's Roaming
assistant. Each knob is enabled/disabled by its parent toggle. Role behaviour is unchanged: the Gateway sets
the values and syncs them to Adopted APs; an Adopted AP shows them read-only ("Set on the Gateway"); a
Monitored AP keeps its own.

Facts (verified, not invented): usteer-2026.12.16 on 25.12.7 (`/sbin/usteerd`; `ubus -v list usteer` lists every
option below in set_config). Semantics are from openwrt/usteer policy.c and main.c (usteer has no option docs).
Negative *_snr values are dBm. Netgrip (/home/pankaj/Downloads/netgrip-main) was studied as a reference only.

## Knobs, presets, defaults
| Parent toggle | Knob (Flux label) | usteer option(s) | Presets | Default | Custom range |
|---|---|---|---|---|---|
| Seamless roaming | Move to a router stronger by | `signal_diff_threshold` (0 = off) | 5 dB · 8 dB · 12 dB | 8 dB | 3–30 dB |
| Band Steering | Steer to 5 GHz when its signal is at least | `band_steering_min_snr` (+ `band_steering_interval` 30000) | -60 · -65 · -70 dBm | -65 dBm | -85 to -40 dBm |
| Roaming assistant | Signal level | `min_snr`=v, `roam_trigger_snr`=v+5, `roam_scan_snr`=v+10, `min_snr_kick_delay` 5000 | -70 · -75 · -80 dBm | -75 dBm | -90 to -55 dBm |
| Advanced (all steering) | How firmly to move devices | `aggressiveness` | Ask only (1) · Ask, then insist (2) · Firm (3) | 1 | 0–4 |

- **Why these defaults**
  - An 8 dB margin avoids ping-pong between two routers of similar strength; 5 dB is for dense homes, 12 dB for open plans.
  - A 5 GHz client at -65 dBm still gets a fast link. At -70 dBm, steering hurts more than it helps.
  - -75 dBm is where a client's throughput falls off and it should look elsewhere.
- **Stuck devices** (user decision: "ask first, force only if stuck"):
  - aggressiveness 1 sends a polite BSS-transition request and never kicks.
  - The Roaming assistant's `min_snr` disconnects only a device that has stayed below the level for 5 s, so it rejoins the stronger router.
  - With Roaming assistant off, nothing is ever forced.
- **Fixes to today's behaviour**
  - `signal_diff_threshold` belongs to Seamless roaming and is written only with Band Steering today. Off means 0, which disables signal-based moves.
  - Saved values the presets don't cover show as Custom. They are never rounded silently.

## Roaming health (inspired by Netgrip's preflight; Flux already writes FT/k/v itself)
On the Mesh page and in Config Health, one check per router, with "Fix" wherever Flux owns the setting:
- 802.11r/k/v are on on every LAN AP interface.
- The same `mobility_domain` is used per SSID on every router.
- Every peer shows in `ubus call usteer remote_hosts` (same L2 network, so neighbour reports flow).
- usteer is running with `network` lan.
- No random BSSID, which breaks FT across reboots.

## Files (expected)
- `public/plugins/mesh/mesh.js`: UI, the shared preset + Custom control, read/write of the usteer section.
- `src/lib/meshCrypto.ts` and `meshSync.ts`: the full steering set in the profile (Gateway → Adopted); older profiles keep working.
- `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh`: apply the synced steering on Adopted APs (same `c.delete` when a value is off).
- `src/lib/audit.ts`: roaming health rules.
- Mock parity, i18n.
- No new ubus methods: uci usteer plus `/etc/init.d/usteer reload`, then `usteer get_config` to verify.

## Apply, rollback, failure
- usteer settings can't cut management access (LAN, IP and firewall are untouched).
- Apply means commit, reload usteer, then read back `usteer get_config`. If the read-back differs, an error is shown and the previous usteer config is restored.
- A Gateway change syncs to Adopted APs like Main Wi-Fi (`mesh.syncAdopted`).

## Tests
- **Unit:** presets ↔ uci mapping, Custom validation, parent toggle off → 0, the sync profile round-trip, health rules.
- **HIL on R1 + R2 (Adopted)**, for every knob:
  - each preset and Custom reaches R1's uci and running usteer (`get_config`) and is synced to R2's;
  - turning the parent off removes the effect;
  - Monitored R2 keeps its own.
- **Real roaming** (user-approved):
  - the laptop's Wi-Fi joins FluxHIL; R1's txpower is lowered temporarily;
  - check the laptop moves to R2, with FT (`iw` / hostapd shows an FT auth) and usteer logging the transition;
  - a continuous ping measures the gap, and the same is done back to R1;
  - txpower and every config end byte-exact.
- Visual check at 320/375/1024/1440, light and dark.
