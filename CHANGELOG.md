# Changelog

Every new feature and every bug fix in Flux, by day, newest first. On a release, `[Unreleased]` gets the version and date, and a new `[Unreleased]` starts above it.

## [Unreleased]

### 2027-01-02

#### Fixed
- **Switching off or removing a VPN connection no longer takes the whole home offline.** OpenWrt dropped the internet line's own route together with the one of the VPN and did not put it back until the line reconnected. Flux now puts it back at once, also when the VPN is switched off in LuCI.
- **PPPoE: changing another internet setting no longer loses the saved password.** The password never leaves the router any more, so the field now says "Saved. Leave empty to keep it".
- **Saving works when a list becomes empty**, for example the VPN kill switch without an exception, or a person without devices. The router refused the whole save before.
- **Dual WAN really keeps https sign-ins on one line while balancing.** The rule for it had a name that was too long, and the router ignored it.
- **Changes waiting to be applied are shown on routers without LuCI too**, and access points with an older Flux can be read again.
- **VPN names the connection that really carries the internet traffic**, and Tailscale's own address is no longer taken for a conflict with the provider.
- **Extend Wi-Fi no longer reports a failure when the connection simply stayed up** during the save.
- **Routes & ARP and the shared-address warning read addresses correctly on more router models**, and the routes show their priority.
- **Confirming a risky change with the router password no longer ends another open session.**
- **The access point alert says when it comes:** after two missed checks, so within about ten minutes.
- **The "things to fix" button in the network wizard scrolls to the list again.**
- **A help text stays open while the mouse is on its `?`**, also when the page moves a little because something finishes loading.
- **Cross-tab mesh sync is blocked while the Gateway waits to confirm or revert a change.** Syncing an access point during an active rollback countdown could copy an unconfirmed Wi-Fi edit before the Gateway rolled back.
- **Adding a WireGuard server device no longer skips the one-time QR code dialog** if the interface is still restarting after a previous device was added; Flux waits for the server public key and fetches it before displaying the dialog.
- **WireGuard client config imports now validate all keys, addresses, AllowedIPs, and Endpoint ports before saving**, naming the exact invalid field instead of writing broken settings.
- **OpenVPN client add, toggle, and delete now restart the OpenVPN service** so changes take effect immediately.
- **Config Health clock-drift fixes now step the router clock immediately** and no longer point the Gateway's NTP server list at its own address.
- **Dynamic DNS now shows real update status, last IP, update time, and provider error categories** (such as refused authentication or unreachable provider) instead of always displaying "Active", using a narrow admin-only reader that never exposes tokens or URLs.
- **Static `/32` WAN connections now configure an on-link default route** and clean it up when switching away from `/32`, preventing unreachable-gateway errors.
- **Dual WAN failover timing wording now matches the real worst-case detection window** (~25–30 s with 5 s ping intervals, 2 s timeout, and 3 missed replies).
- **Parental Controls now asks for confirmation before blocking a device**, warning that you may be blocking the device you are using.
- **Port Forwarding now warns when an active rule targets a device without a fixed address** and offers a one-click "Set fixed address" button.
- **Protection & Adblock now notes that devices using another or private DNS server bypass router ad blocking.**

#### Changed
- **Loading looks the same everywhere.** Every page, tab, sub tab, dialog and side window now shows "Loading…" in cards that already have the size and place of the real ones, instead of an empty card that turned into something else. Flux remembers the sizes in your browser, so it fits your own network.
- **Internet status light: choose Blinking or Steady.** Both show the colour you picked for each state; Steady keeps it on without blinking, also on your Adopted APs. This replaces "Colours" and "One colour": a router that used One colour now blinks in the colours. A light with only one colour still tells the states apart by blinking.
- **Overview: the System card now comes before Security and Health.**
- **WireGuard client list labels which tunnel carries internet traffic vs standby** when two or more enabled full-tunnel (`0.0.0.0/0`) clients are present.
- **Local Network › Active Leases aligns the table edges with the card header**, places Search and the **Static devices** button on the right directly above the Action column, and styles **Static devices** (blue primary) and **Make static** (green) with standard Flux buttons.
- **Flux opens a little faster:** the large health check is loaded when it runs, not with the first page.
- **Everything that opens now comes in smoothly: pages, tabs, sub tabs, dialogs, side menus, popups and help texts.** Content that is still loading shows its outline first and then fades in, nothing moves twice, and what closes fades out without blocking the next click. With "reduce motion" set on your device nothing moves.

### 2027-01-01

#### Fixed
- **Batched router reads no longer bypass secret redaction for `network` or `ddns`.** WireGuard private keys and DDNS passwords stay redacted across single and batched requests alike.
- **Technical Details preview now labels newly added sections as created across all configs** (including `dhcp`, `firewall`, and `wireless`), not only `network` and `ddns`.
- **Network Segment Custom DNS rejects invalid non-IPv4 entries immediately** with an inline error instead of adding them as flagged chips.
- **Protection & Adblock warns when both Adblock and AdGuard Home are active**, both on the page and when enabling Adblock while AdGuard Home is already running.
- **WireGuard no longer exposes private keys through live status checks.** Flux now reads only public keys, handshake timestamps, and transfer counters instead of calling `wg show all dump`.
- **Creating Guest or IoT Wi-Fi networks and previewing Network Segment changes now work properly with secret-redacted settings.** On OpenWrt 25.12, staged edits to `network` and `ddns` were hidden from the secret-redacting helper during an uncommitted transaction, causing Guest/IoT creation to fail silently and hiding staged `network` additions in the Segment review diff. Flux now reads staged edits through the router's own session while still redacting secrets and displaying added sections cleanly.
- **Administration displays the router clock in the router's configured time zone** rather than the browser's time zone.
- **Beacons software removal now shows why a needed package cannot be removed** (for example `dropbear`) instead of failing silently.
- **Leaving the mesh on a Gateway refreshes access-point links first** so an AP that recently fell back to wireless-only is named in the warning.
- **Speed & Uptime identifies the active WAN line accurately** when another unmanaged interface shares the same physical device.
- **Port Forwarding automatically opens Advanced options when editing a rule** that restricts source IP or disables NAT loopback, so active limits are visible immediately.
- **Network Segment wizard shows name errors on Step 1 and keeps Network settings open** after fixing an error, instead of silently disabling Next or collapsing the panel.
- **Refreshing adblock lists sets the WAN reload trigger when missing**, so lists installed enabled without a trigger reload automatically after reconnects.
- **Fixed sudden "Session expired" errors while saving settings.** On OpenWrt 25.12, checking the router password while a rollback-protected change was waiting to confirm could close the active sign-in session. Flux now keeps the active session intact until the change is confirmed or reverted.
- **SQM now shows the real error message when applying settings fails**, instead of hiding it behind a generic notice.
- **Extend Wi-Fi waits longer before warning on reconnect.** Re-joining a Wi-Fi network now allows up to 45 seconds for an IP address before suggesting the password may be wrong.
- **Speed & Uptime improvements.** Speed tests now report plain-language errors instead of raw tool messages when the internet is offline or blocked, record which internet line was tested, preserve event order when the router clock jumps backward, and show notices when SQM is active or when the router's CPU was busy during the test.
- **Secret VPN keys and Dynamic DNS tokens are no longer returned over the router API.** `network` and `ddns` reads now go through a narrow helper that strips private keys, preshared keys, and passwords before replying, while leaving editing and staged changes intact (and preserved across firmware upgrades).
- **Alert test messages now report refused HTTP requests accurately.** When ntfy or Telegram rejects a request with HTTP 401/403 or another error code, Flux reports the HTTP status instead of claiming the server was unreachable.
- **Dual WAN validates empty health-check lists, shows active/offline lines, keeps HTTPS sessions sticky, and explains failover timing.** An empty tracking-address list is refused instead of falling back to defaults, Advanced details states the 5 s / ~15 s timing, online/in-use status is read from `mwan3`, load balancing keeps HTTPS (port 443) sticky per connection, and the warning triggers when fewer than two lines are actually online.
- **USB sharing checks folders, allows guest writes when opted in, and warns when a drive is unplugged.** Enabling SMB or DLNA verifies the target folder exists on the drive, writable guest SMB shares map cleanly on OpenWrt 25.12 so files can be created when opted in, and an unplugged drive shows a warning notice on both cards.
- **Port Forwarding, DMZ, and Network Doctor catch more misconfigurations.** Port Forwarding re-reads live firewall rules before saving and warns before exposing risky ports (SSH, HTTP/S, SMB, RDP, VNC) without a source IP limit; DMZ warns on offline or dynamic-lease hosts with a one-click fixed-address action; Network Doctor detects double-NAT even when the public IP lookup fails.
- **Config Health, Parental Controls, Local Network, Tailscale, and System Log fixes.** Config Health skips disabled radios and does not warn about offloading vs SQM on access points; moving a device between people removes it from the previous person; Local Network refuses a DHCP pool that contains only the router's own address; Tailscale scans every active uplink for CGNAT (`100.64.0.0/10`) clashes; System Log reads kernel routes via `/proc/self/net/route`.
- **Extend Wi-Fi, Network Segments, Protection, Administration, Usage History, WireGuard, Mesh, Channel Scanner, and LEDs fixes.** Extend Wi-Fi shows the current uplink and ignores stale uptime when checking a new join; Network Segments rejects names without letters/numbers and discards previewed staged changes on close/apply; enabling adblock sets `adb_trigger` to the active WAN interface if unset; Administration refuses duplicate access-point hostnames and always shows the Turn LEDs on/off buttons; Usage History hides entries from pre-2020 wrong clocks; WireGuard server checks UDP port-forward clashes before staging `wg0`; leaving the mesh on a Gateway warns which access points are connected over Wi-Fi only and would be cut off; Channel Scanner continues to show an access point's radio verdicts even when its automatic-channel mode differs from the Gateway's.
- **Creating a snapshot on nearly full storage no longer hangs.** The lock file now lives in temporary memory and free space is checked before locking, so the router replies immediately when there is not enough room.
- **Clicking a help `?` button with a mouse keeps the explanation open.** Before, moving the mouse over `?` opened the tooltip and clicking it immediately closed it again. Clicking now pins it open until you click again, click outside, or press Escape.
- **Overview topology no longer counts access-point devices under the Gateway.** Devices connected to an Adopted or Monitored AP appeared under the Gateway's Wi-Fi or Wired hubs as well as under the access point in Beacons. Each router now shows only its own devices; the Connected Devices table below still lists the whole fleet.
- **ARP Neighbor Table and access-point duplicate-IP check now work on OpenWrt 25.12.** Reading `/proc/net/arp` directly was blocked by OpenWrt's symlink permission check, leaving the ARP table empty and disabling the duplicate-address warning when switching to Wired AP mode. Flux now reads live neighbors from its Netlink helper (`reachable`, `stale`, `permanent`) and only falls back to `/proc/net/arp` if the helper is absent.
- **Access point Admin hostname check now matches the router's rules.** Single hyphens like `-` are rejected immediately with the standard hostname guidance instead of making a failed round-trip, and a failed system-settings read now shows a retry panel instead of leaving Apply enabled with nothing happening.
- **SQM no longer shows Active when configured on the wrong interface.** If SQM points at a device that is not the current internet connection, the page now reads "Not shaping WAN" and names both devices. Rates above 1000 Mbps also show a note that most home router CPUs cannot keep up with software shaping.
- **Logging out now also closes sessions on signed-in access points, and idle tabs no longer send repeated login checks to access points without a password.** Password checks now close their temporary session immediately instead of leaving it open for 10 seconds, and the periodic check while the notifications bell is closed only checks the router you are signed in to.

#### Added
- **IPv6 page shows the provider's delegated prefix and warns when none is given.** When the internet connection receives an IPv6 address but no prefix for devices, a notice explains why and suggests Relay mode.

#### Changed
- **Packet Steering card layout.** Moved the CPU cores badge next to the Packet Steering heading and `?` help icon with breathing room, and vertically centered the mode dropdown against the whole card.
- **Main Wi-Fi band settings help icon.** Moved the `?` help icon beside `SSID status & visibility` and prefixed its tooltip with `Hide SSID:` so it is clear which toggle it explains.

### 2026-12-31

#### Added
- **Port Forwarding and Dynamic DNS warn when there is no public address.** When the router is behind a shared provider address (carrier-grade NAT) or another router, both pages now show the same notice explaining why incoming connections cannot reach it and what helps.

#### Changed
- **Band Steering no longer turns devices away while they connect.** A simple device that knows only one access point could be kept out for minutes because another router heard it better. Every device is now let in first and moved to the better access point or band afterwards. Only a device with a signal below the limit of the Roaming assistant is still refused. Routers in use change over with the update.

#### Fixed
- **A phone with a weak signal is no longer thrown off the Wi-Fi.** With the Roaming assistant on, the router disconnected every device below the chosen level after 5 seconds and refused to let it back in, even where no router was closer. In far corners phones lost the connection again and again. Devices are now only asked to move, and only to a router that hears them better. Routers in use change over with the update; the chosen level stays.
- **A phone on the Wi-Fi of an access point is no longer listed as "Wired".** Devices, Overview and the device panel on the Gateway now show its band, signal and access point, also when you are not signed in to that access point. If the router cannot tell how a device behind an access point is connected, it says "Unknown". In the seconds right after it moves from one router to the other it reads "Unknown" until the access point answers.
- **Walking between the router and an access point is now fast every time**, on the main and the Guest Wi-Fi. A router remembered a device that had left and turned it away when it came back within minutes; the device was then offline for 10 seconds or more. The router now forgets a device as soon as it shows up at another one.
- **Changing from the main Wi-Fi to the Guest or IoT Wi-Fi of an access point.** A device that had just been connected to the router could stay without an address and internet for up to 5 minutes. It now gets online within seconds.
- **Guest and IoT Wi-Fi on an access point: a restart right after switching it on is no longer missed.** The access point could keep showing "On the air" and broadcast the network although the way to the Gateway was blocked, and did not renew the filter that keeps guests of different access points apart.
- **Guest and IoT Wi-Fi on an access point go off the air when the Gateway cannot be reached through them for 3 minutes**, because devices would get no address. They come back by themselves, however long it took; before, the access point gave up after 10 minutes.
- **Switching IPv6 off for the Guest or IoT Wi-Fi.** A device that missed the message (a sleeping phone, for example) went on trying IPv6 and waited for answers that never came. It is now refused at once and goes on over IPv4.
- **Walking back to an access point on the same channel.** Now and then an access point kept the old registration of a device that had just left, and refused its fast return: the phone needed a second attempt. The old registration is now removed reliably.
- **Guests walking between the router and an access point.** Fast roaming never worked on the Guest Wi-Fi: the access point blocked the message with which the routers hand over a device. Guests lost the connection for seconds. They now move as quickly as on the main Wi-Fi.
- **A new Guest or IoT network gives out addresses at once.** After every Wi-Fi change, Flux's own check of the radios held up the restart of the address service, so new devices could wait up to 20 seconds.
- **Fast roaming after a restart of the network service.** When the router's network service was restarted, one Wi-Fi band could lose fast roaming without a message: phones walking between the routers were offline for 10 seconds or more. Flux now notices this and repairs that band by itself within a minute.
- **IPv6 for the second of the Guest and IoT networks.** When one of them was already there, a newly created second one got no IPv6 addresses until the internet connection was renewed. Now it gets them at once.
- **Creating two network segments one after the other:** the window for the second one could jump back to its first step, or close, and lose what was typed, while the router was still confirming the first.
- **The Overview shows the signal of an access point that is connected over Wi-Fi.** It only said "Wireless", because the signal was never passed on.
- **"Broadcast on access points" stays up to date while the page is open.** An access point that lost its way to the Gateway still read "On the air" until the page was opened again.
- **The Wi-Fi schedule of a renamed guest or IoT network reaches the access points** also when both bands are renamed quickly one after the other.
- **A stopped roaming service is now reported even when it is set to start at boot.** Before, Roaming health and Config Health stayed "All good" as long as the roaming service was enabled at boot.
- **Uninstalled roaming service with leftover settings:** the Mesh Wi-Fi page now shows the hint to install it and disables steering controls instead of assuming it is still installed, including on an Adopted AP.
- **Roaming health reports when an access point is no longer heard.** When the roaming service on the Gateway heard no other routers at all, Roaming health and Config Health skipped the check and stayed "All good". They now flag each missing Adopted AP.
- **Guest Wi-Fi explains shared local names.** Because one DNS server answers both networks, the Guest Wi-Fi page now notes that guests can look up local names of the main network while the firewall still blocks access to those devices.
- **Snapshots refuse when storage is nearly full.** Taking a snapshot now leaves safety headroom on the router's storage and shows how much space is free instead of filling the storage.
- **Software updates on phones:** each router's selection box now carries a screen-reader label matching the desktop table.
- **Internet (WAN) explains refused PPPoE sign-ins.** When a PPPoE connection is down because the provider refused the username or password, the status card now says so instead of showing only "Disconnected".
- **Internet (WAN) catches invalid cloned MAC addresses, low MTU and bridged Wi-Fi ports, keeps IPv6 on the ISP VLAN, and updates live status.** Group, all-zeros and broadcast MAC addresses are refused; an MTU below 1280 bytes warns that IPv6 will stop; Wi-Fi interfaces bridged into the LAN are no longer offered as a WAN device; IPv6 follows when an ISP VLAN is added or removed; and the status card refreshes automatically while open.
- **Main Wi-Fi refuses to overwrite concurrent changes made outside Flux.** If a Wi-Fi setting you edited was also changed in LuCI or over SSH while the page was open, Apply now stops and tells you what changed on the router instead of silently overwriting it (passwords are never shown in the warning). Saving one network also leaves untouched options on the other networks alone.
- **Consistent 3-column access-point tables and wider Network Doctor rows.** Guest Wi-Fi, IoT Wi-Fi, Wi-Fi Schedule, and Channel Scanner now display routers and access points in the same 3-column `Router | Mode | Status` layout used on the Beacons page (stacking cleanly on small phones). Network Doctor now lets check messages fill the full row width before wrapping, with the status badge aligned on the right.
- **Putting back a backup on an access point** now always removes the filter of a guest or IoT network that the backup does not contain.

### 2026-12-30

#### Security
- **Firewall changes that would lock you out are refused before they are written.** This covers a zone policy, a rule, its order, switching it off and deleting it, checked against the network your browser is on.
- **DMZ keeps the router's own ports**, so the router stays reachable for you.
- **IPv6 for guests and IoT devices is as closed as IPv4**: they reach neither the router nor a device of your main network, whatever address they give themselves.
- **Guest, IoT and segment devices are kept apart across Wi-Fi bands too**, not only on the same band. Config Health finds older networks without this and offers a fix.

#### Added
- **Port Forwarding names a program that already has the port open through UPnP** before you apply.
- **UPnP page: two notes.** It says when another router or your provider stands in front, so that opened ports do not reach the internet, and what it means to switch secure mode off.
- **Guest and IoT Wi-Fi on your access points.** The new switch "Broadcast on access points" brings the Gateway's guest or IoT network, with the same name and password, to every Adopted AP. Guests keep their connection while they walk through the house. The traffic still goes through the Gateway and stays separate from your main network. New networks have it on; existing ones wait for your click. The page shows what each access point says, and why a network is off there.
- **IPv6 for Guest and IoT Wi-Fi.** Guests: on or off. IoT: off, private only, or with internet. If your main network uses the provider's whole range, Flux asks before it makes room. The page says why when IPv6 is not possible.
- **Scheduled Tasks: choose instead of type.** How often, hour, minute, weekday, day and month come from lists, and the choice is shown in words with its cron pattern. A month offers only the days it has.
- **The scheduled reboot also appears under Scheduled Tasks.** Edit or remove it there or in Administration; both pages show the same reboot.
- **Every time is chosen from hour and minute lists**: scheduled reboot, blocked hours, bedtime, Wi-Fi schedule, quiet hours of alerts and speed test. Impossible times are also refused when they are saved.
- **Access points catch up by themselves.** An Adopted AP that was away during a Wi-Fi change gets the current Wi-Fi once it answers again, while Flux is open.
- **Config Health names a second DHCP server** on your network, for example an old router that was plugged in.
- **Network Segments: Quick Templates stay visible**, above your segments, and always offer a name and VLAN that are still free.
- **Firewall page says what offloading switches off** (SQM, device limits, Usage History, VPN) before you apply, and marks rules that have no effect.
- **"Set password" goes straight to the password card**, from Overview, the bell and Config Health.
- **Tailscale:** a notice when your provider uses the same address range as Tailscale.

#### Changed
- **Every Wi-Fi page lists only its own networks.** Main Wi-Fi no longer shows guest, IoT or segment names, neither under Unified Wi-Fi nor per band. An Adopted AP shows the Gateway's guest and IoT network on their own pages, to read only, with the bands, the state and a QR code.
- **Wi-Fi Schedule is now the tab after IoT Wi-Fi**, because it lists the networks of all of them.
- **Every Wi-Fi name has its own code for fast roaming**, the same on all routers. Before, all names shared one. Mesh Wi-Fi and Config Health find older settings and fix them.
- **IoT devices are never moved between routers or bands by the roaming service.** Many of them lose their connection when asked to move.
- Scheduled Tasks has two cards: "Cron Jobs" for a new task and "Scheduled Jobs" for the list below it. Edit and Remove follow the design of the other pages.
- **Wi-Fi Schedule on an Adopted AP says "Managed by Gateway"**, like the other pages the Gateway sets up. A schedule made there earlier stays listed, so you can remove it.
- **Access points that need a sign-in are named once**, in the notice, on every page. The list below it shows only those with something else to say.
- Router builds no longer contain the demo router, so the sign-in page loads less.

#### Fixed
- **Renaming or deleting a unified network leaves a guest network with the same name alone.**
- **Restarting the network service** (after installing WireGuard) could bring the router back without its internet connection. Flux now checks for this, restarts once more, and says so if something is still missing.
- **A Wi-Fi schedule follows a guest or IoT network to its new name.** Before, the renamed network stayed on at night.
- **Wireless Backhaul:** "Turn off" appears by itself after the last link is removed.
- **Overview** blamed your provider (carrier-grade NAT) when the reason was only another router in front of this one. It names the right one now.
- **Adopted AP:** the Guest, IoT and Network Segments pages now say correctly which networks come from the Gateway.
- **A new network could take the address range of your internet line** while that line was just reconnecting. Flux now waits for the line before it checks.
- **DNS aliases that point at each other, or exist twice,** stopped DNS and DHCP for the whole network. They are refused now, and so are DHCP DNS servers the router cannot read.
- **Internet and Local Network:** addresses that cannot work (network or broadcast address, a gateway outside the network) are refused in the form, and an overlap is named before the review.
- **Network Doctor** called a dead line healthy when it still remembered a name. It asks the line itself now.
- **Software** said a package was removed although other packages still need it. It says so now, and an invalid search text gets a message.
- **Roaming between routers** did not come back on 5 GHz after a Wi-Fi change, because the network returned later than expected.
- **Beacons:** an access point that missed a sync stays "Out of sync", with its Sync button, until it is synced.
- **Wi-Fi Schedule:** a network that came back without a signal is restarted. If the interface is gone, it is no longer remembered as switched off.
- **Firewall rules:** "Any" covers every protocol. Lists of ports, MAC and IP addresses are saved in the form the router reads. A refused save leaves nothing waiting.
- **Diagnostics:** ping and traceroute end in time when the target does not answer.
- **Block and allow lists of Main Wi-Fi** now also reach the Adopted APs.
- **Overview** draws an access point that is off as Offline.
- **Snapshots** of another router model leave ports, switch, radios and LEDs alone.
- **Internet page** keeps the settings of connection types it does not manage (MAP-E, MAP-T).
- **Network Segments:** two names that would collide inside the router are refused.
- Local Network → Interfaces waits for the real state after Start, Stop and Restart.
- The Internet page no longer asks about unsaved changes when nothing was changed.
- Help in Parental Controls opens on phones while the schedule is off.

### 2026-12-29

#### Security
- **Flux warns when the router has no password**: at the top of Overview, in the bell and in Config Health, until one is set. Access points you are signed in to are checked too.
- **Hide private details with one click.** The eye button blurs names, addresses, accounts, keys and QR codes on every page.

#### Added
- **Unified Wi-Fi: country and transmit power per band** when creating and editing. Transmit power is a plain dBm list, with all bands in one line.
- **Main Wi-Fi says what a change costs** before you apply it: devices that must join again, a password that differs between bands, a channel the country may forbid, too many networks for the radio.
- **Alerts:** ntfy and Telegram can be switched off separately.
- **Internet status light:** choose a colour for each state.
- **DNS & Local Names: Allowed domains** lets single domains through the DNS rebind protection.
- **Every tab has its own address**, so Back, Forward and reload return to the exact view.
- Guest and IoT pages say that these networks are on this router only, not on its access points.
- The device panel explains private Wi-Fi addresses.

#### Changed
- Main device buttons (Pause, Block, Kick, Wake) are at the top of the device panel.
- Action buttons have the same icon everywhere, and messages are filled with the colour of their status.
- The Snapshots card is simpler: the list first, one schedule row, then copies outside the router.

#### Fixed
- **Pause, Block and schedules end running connections at once**, not only new ones.
- **5 GHz stayed silent after a Wi-Fi change made in LuCI.** The router brings it back by itself.
- **Addresses that can cut your home off are refused** for static routes, static devices, DMZ and WireGuard, and a port that is already forwarded is named.
- **Device names that would stop DNS and DHCP** are refused. A name you saved wins over the one the device gives itself.
- **Software:** the package Wi-Fi needs can no longer be removed, and a failed install leaves nothing behind.
- **Network Doctor** reports names that do not resolve.
- **Wi-Fi Schedule:** a network can have several schedules, they follow a rename, and nothing is switched off before the clock is right.
- **After a rollback nothing stays waiting**, and a reloaded page shows the countdown again.
- **Administration:** saving the time zone no longer brings back an old hostname.
- **"Session expired"** stops all requests until you sign in again.
- **Beacons → Manage → Clients** lists Wi-Fi devices whose address is not known.
- **Help texts open with a tap** on touch screens.
- **Alerts:** a switch changed during a refresh was silently put back.
- The clock button no longer covers the time in 12-hour mode.
- The Devices table fits every window width.

### 2026-12-28

#### Added
- **Setup Wizard can turn on Wi-Fi** on a freshly flashed router, where OpenWrt leaves every band off.
- Back-to-top button after scrolling, and a Live Monitor picture on the website.

#### Changed
- **One notice design** for sign-in and every important message.
- **New look for details**: "This Router" on Overview, the device panel, port details and the review windows show names and values in clear columns.
- Setup Wizard: new Summary with one section per step and an Edit button.
- Usage History uses the same bars as Speed & Uptime.
- Clearer wording on the sign-in page, and page titles no longer repeat the menu name.

#### Fixed
- **IPv6** no longer says "Server Active" when nothing is handed out.
- Changing only the internet switch on the IPv6 tab no longer turns on IPv6 for the LAN as well.
- A release no longer hangs while its package feed is published.
- Card corners stay round next to tables, and long button labels fit at 320 px.

### 2026-12-27 and earlier

#### Security
- **The Gateway checks each access point's HTTPS key before it sends a password or session.** The access point names its key in its pairing proof, so a device in between that passes everything on gets nothing, and a renewed certificate is accepted without a question. A router that is not paired is only signed in to by hand. `flux-mesh` now needs the `curl` package (about 0.4 MB to download).
- **Access points prove that they belong to your network.** Each router gets its own key when it joins (inside the locked join code) and must answer a fresh question with it. A router that only claims to be an access point is shown as **Not paired**: no Wi-Fi settings, schedules or copies are sent to it and it is never ticked in advance in the sign-in window. Access points check their Gateway the same way. Access points that joined earlier are paired when you sign in to them; update Flux on them first. Removing a router withdraws its key.
- **Mesh join codes no longer expose the admin password to offline guessing.** Password-sync codes are now `FM4P.` envelopes locked with a random 20-character sync key (~99 bits) that is held only in the Gateway tab's memory; the 8-digit PIN travels inside the envelope, so joining needs the code + sync key. Codes without the password stay plain `FM3.` + PIN. Legacy `FM3P.` codes still decode. Router-side `flux.mesh` is unchanged.
- **rpcd ACL**: replaced the `uci: ["*"]` wildcard with the explicit list of configs Flux uses (no access to `rpcd` login hashes or `luci`). Documented that the `flux` admin group is root-equivalent.
- **`flux.ap` relay**: plain-HTTP fallback for beacon calls now requires a per-beacon, per-tab opt-in; beacon sign-ins otherwise use HTTPS only.
- **No automatic third-party requests**: the public-IP lookup (api.ipify.org) now runs only when you press "Look up".

#### Fixed
- **Check for updates on the Gateway could show an older version for an access point.** When the access point was not signed in, or an earlier check finished late, its last saved answer stayed on screen. Now the version the Gateway found is shown with a **Sign in** button in the row, a signed-in access point is asked again, and a router that does not answer says so.
- **The update counter** on System & Admin and the Software tab counts Flux updates only. It used to add every add-on package with a newer version; those are listed on the Software tab when you check for them. **Router Features & Apps** shows how many apps you can still install.
- **"Reset to pre-Adopt backup" could not undo an upgrade from Monitored to Adopted AP.** The router saved its backup only after Flux had already converted it (WAN port bridged into LAN, WAN/DHCP/firewall off), so the backup held the converted settings. The upgrade now asks the router to save its backup first (new `flux.mesh save_snapshot`, refused while Adopted so the real backup is never overwritten); Switch to Monitored / Leave with reset then returns the original setup, WAN port included. Without reset the router stays an access point and a bridged WAN port stays bridged; every reset option now says so. Verified on hardware: call order `save_snapshot > set_mode`, old backup replaced, refused while Adopted.
- **Mesh Wi-Fi → Leave Mesh** on an Adopted AP now asks in the same popup as Beacons (same wording, reset option and hint) instead of an inline card. Plugins get `api.ask()` (Flux's own popup) and the shared leave wording (`api.copy.leaveNetwork`).
- **Devices:** the "beacon not signed in" notice is vertically centred, and the "5s poll" option is gone (the list refreshes every 10 s).
- **Devices of the main network showed up as a node's devices.** When a node has its own Wi-Fi uplink to another router (e.g. 192.168.0.x), the Gateway listed that network's hosts (router, DNS servers) as the node's clients under "Other", appearing and vanishing as their neighbour entries aged. The node's uplink and WAN are now treated as upstream (`nodeClientScope`, also used by Beacons → Manage → Clients). Verified on hardware.
- **Monitored AP wording:** its Beacons card says "Joined to network / This router is already part of a network" without an "Open Mesh Wi-Fi" button, the leave button next to the Gateway reads "Leave" and opens "Leave the network?" / "Leave network" on Adopted and Monitored APs alike, and Mesh Wi-Fi shows "Not part of Mesh Wi-Fi" instead of a mesh router list and "Leave Mesh". Verified on hardware.
- **Beacons → Manage → Clients** names bands from the shared list: unknown reads "Other" (was "? GHz") and 2.4 GHz no longer reads "24 GHz".
- **Beacons → Manage → Firewall** said the firewall was off on a router whose fw4 rules were loaded (fw4 sets up and exits, so `rc` never reports it running; verified on 25.12.6). The note now follows "starts at boot", and zones show Incoming / Outgoing / Forward.
- **One name per address field:** Router address, Subnet mask and Gateway address everywhere (node LAN & WAN tab, Access Point, Guest, IoT, Segments, Beacons, WAN, LAN review); the node tab's "WAN Protocol" is "Connection type" like WAN.
- **Overview:** the Live badge on the Speed card (1 s sampling) reads a steady "1s" instead of flickering; longer refresh periods still count down to 0. The Topology header no longer shows a floating WAN device name that moved on every refresh.
- **WAN DNS uses the same preset picker as LAN** (ISP / Cloudflare / Quad9 / Google / AdGuard / Custom plus the server list), and custom DNS with no servers is refused instead of leaving the router without DNS.
- **"This page could not be loaded" → Retry did nothing.** After Flux is updated on the router, an open tab still asks for the old page files; the browser remembers the failed load, so retrying could never work. Flux now checks whether the router answers: if it does, it says Flux was updated and offers **Reload** (asking first if you have unsaved edits); if not, it says the router is not answering. Verified on hardware (missing page file, and router unreachable then back).
- **Session expiry with several requests in flight** probed the session once per request and could send you to the Login screen, losing unsaved edits. It now checks once and shows one "Session expired" dialog over the open page; that dialog now also sits above any other open dialog. Verified on hardware (session destroyed on the router while a LAN edit was unsaved).
- **Batch replies were matched by position**, so a dropped reply could hand one call another call's data; replies are now matched by id and a missing reply is an error. A captive-portal/proxy HTML page is reported as such instead of "router unreachable".
- **Keep / rollback timing:** the countdown follows the real clock (a background tab can no longer show time the router does not have), it cannot revert while Keep is still talking to the router, and the router's own timer now runs 20 s longer than the on-screen countdown so the UI always decides first. Both "nothing to confirm" replies (NO_DATA, NOT_FOUND) read as "already rolled back". An apply that times out says it is unclear whether it applied and that the router undoes it by itself. Verified on hardware: rollback apply sends timeout + 20; Keep, Revert, countdown expiry (UI reverts at 120 s of 140 s) and Keep after a router-side rollback ("not kept", settings re-read).
- **Revert / failed-edit cleanup was too wide:** a revert now touches only the configs the change applied, and a failed edit only discards its own recent edits, not other edits waiting in the Changes bar.
- **"Could not check" no longer reads as "nothing pending"** when `uci changes` cannot be read (Changes bar, LAN/Wi-Fi applies, Config Health fixes, History, mesh monitor). Verified on hardware.
- **Changes bar applies DHCP, uhttpd and rpcd edits with a rollback timer** (AGENTS.md §4); Smart Queue, Dynamic DNS, UPnP and USB sharing now apply with verified confirm.
- **SSH:** keys are written before password login is turned off, and a failed key write stops the save; Save SSH is disabled (with a warning) while password login would be off with no key; a failed SSH server restart is reported. Verified on hardware (guard only; SSH settings were not changed).
- **Administration errors** now show the router's reason (e.g. "Could not change password: PERMISSION_DENIED").
- **DHCP pool on LANs wider than /24:** the From/To fields now edit the 256-address block the pool is actually in (they used to show, and save back into, the first block). A start of 0 no longer reads as the default 100. IPv4 addresses with leading-zero octets (`192.168.01.1`) are rejected.
- CI now runs builds and tests on pull requests to `master` (it targeted a non-existent `main`).
- **Friendly name and Static IP for devices behind a router-mode Monitored AP were saved on the Gateway**, where they did nothing (that AP hands out their addresses). They are now read from and saved on that AP — Devices, the device drawer and Overview show them on the Gateway — with the same "Sign in to <router>" / offline gate as the device's limits; an offline device reserved only on the AP still appears and can be edited or removed. Verified on hardware: the AP then hands out the reserved address.
- **Beacons → Manage → Wi-Fi shows "IP & DHCP range"** like Main Wi-Fi, from the node's own interfaces and DHCP pools (shared `IpDhcpRow`).
- **QR codes longer than ~134 characters could not be scanned** (QR version 7+: every WireGuard client config and long Wi-Fi name + password combinations). Alignment patterns on the timing line were skipped; verified by decoding Flux's output with an independent decoder. The QR quiet zone is now the 4 modules the standard asks for.
- **Adopted APs offered settings that break them**: Guest/IoT Wi-Fi, Extend Wi-Fi, Operation Mode, Segments, Dual WAN, Dynamic DNS, Smart Queue, Port Forwarding, DMZ, UPnP, Firewall and Protection now show one "Managed by Gateway" panel with a link to the Gateway; their Software tab no longer offers Gateway-only apps; LAN DHCP cannot be turned on there (also refused by `saveLan`).
- Channel Scanner no longer offers "Use clearest" for the channel already in use; Usage History and Parental Controls no longer print a device's IP twice; a single downtime event reads "1 event".
- **Setup Wizard could not finish.** Each step applied separately (rpcd allows one pending rollback, so a WAN + Wi-Fi change was refused), and re-running it with unchanged settings failed with "No pending configuration changes". It now stages every step and applies once with rollback; an unchanged run says "Nothing to change", and the password is set only after the rest applied.
- **Restoring pre-Adopt settings could start a second DHCP server** on the Gateway's network (a backup with `dhcp.lan.ignore=0` on the same subnet). Restore now keeps DHCP off when the router's LAN is on the Gateway's subnet and says so; it also clears Flux mesh roaming (mobility domain `4f57`) carried inside an old backup.
- **Removing a node with "restore" reported only "Dropped from beacon list"**: the restore reloads the node's network mid-call, so the reply is lost. The Gateway now asks the node whether it left before reporting.
- **Mesh Wi-Fi "Leave Mesh" on an Adopted AP** now offers the same "reset to pre-Adopt backup" choice as Beacons.
- **"Update all" no longer updates the Gateway while an updated node is still down**: each node must answer again after its update, otherwise the Gateway update is held with the node named.
- **A refused firewall change explained nothing.** When another tab's change still waits for Keep/Revert, rpcd refuses new changes; Flux now says so, and the Firewall screen shows the reason in every error.
- **A Monitored AP kept the Adopted-era Wi-Fi profile revision**; it is now cleared on switching to Monitored.
- **Parental controls, Block and bandwidth limits now work for devices behind a router-mode Monitored AP.** Such an AP gives its devices its own network (NAT), so the Gateway only ever sees the AP: rules written on the Gateway silently did nothing (verified on hardware). Flux now works out per device which router forwards its traffic (from each router's routes, `lib/controlPlacement.ts`) and keeps the rule there; Adopted APs and access-point Monitored APs stay on the Gateway. Every limit change is re-read on that router before Flux reports success.
- **Limits now also apply on Guest/IoT Wi-Fi**: new block/pause/schedule rules match every source zone (`src '*'`) towards the router's upstream zone, instead of `lan` only.
- **Wi-Fi clients of an Adopted/Monitored AP were listed as "Gateway · Wired"**, and Kick went to the wrong router. OpenWrt 25.12 netifd rejects `network.wireless status` over `/ubus` (it refuses the session argument every call carries); Flux now falls back to `luci-rpc getWirelessDevices`, keeps AP clients it has no IP for, and the Devices-table Kick goes to the AP hosting the device.
- Config Health scan results and Network Doctor results are now cleared on logout, and a scan that finishes after logout is discarded instead of being shown to the next session.
- Network Doctor no longer contacts api.ipify.org when its page opens; the CGNAT check uses an IP you already looked up, and only "Re-run" may do a fresh lookup.
- Config Health fixes confirmed the rollback immediately, defeating it; they now confirm only after the router keeps answering.
- Beacon clock/Wi-Fi country sync applied with a rollback timer but never confirmed, so rpcd silently reverted it.
- IPv6, Dual-WAN, WireGuard/OpenVPN/PBR, DNS records, static leases, device blocking, parental controls, bandwidth limits and the uhttpd default page now apply with rollback and verified confirm (AGENTS.md §4).
- Enabling the HTTPS redirect now checks for an HTTPS listener and TLS library first, and hands the session over to `https://` inside the rollback window.
- Moving Flux to a new origin (LAN IP change, HTTPS redirect) now carries the rpcd session across, so `uci confirm` is accepted (rpcd only accepts confirm from the session that applied).
- Login no longer changes the router clock automatically; it only warns.
- Package removal now also cleans Flux cron entries when they were the only lines in the crontab, and removes the Flux scheduled-reboot entry (`# flux-reboot`).
- "Keep changes" no longer reports success when the router had already rolled back (confirm returned NO_DATA); it shows "rolled back" and reloads. Other confirm errors keep the dialog open so you can retry or revert.
- Starting a rollback-protected change while another router's confirmation is still open no longer confirms the older change blindly: it is confirmed only if that router still answers, otherwise left to roll back (with a notice).
- `flux.monitor capabilities` escapes UCI strings (built with jshn).
- `flux.mesh status` (read ACL) no longer creates/commits a pairing PIN.
- `flux.mesh` / `flux.ap` no longer assume `br-lan` / `wan` names: the LAN device is read from netifd and WAN is identified by its masquerading firewall zone.

- **Pending-rollback guard.** On rpcd, a plain `uci apply` sent while a rollback window is open applies nothing *and* deletes the rollback snapshot, so the pending (often network/firewall) change can no longer roll back (verified on 25.12.6). Flux now refuses plain apply, commit and a second rollback-apply while a window it armed is open (per router, survives a tab reload), and the page behind the Keep/Revert dialog is inert (no keyboard access, no ⌘K palette). Limitation: windows armed by LuCI or another browser session cannot be detected.

- **Mesh leave / remove / re-adopt now consistent from every screen.** The Gateway kept showing a router that left on its own, and a router the Gateway had removed stayed hidden after re-adoption. Cause (verified on 25.12.6): umdns caches a router's mDNS record for its TTL (4500 s) and does not replace it when the router's role changes, and removal tombstones compared two different routers' clocks. The Gateway now asks each router for its live mesh identity (new read-only `flux.mesh identity`, the only method granted to unauthenticated callers via `acl.d/flux-mesh-public.json`; it exposes only what mDNS already broadcasts plus a random join id). A router that left is dropped at the next poll; tombstones record the router's join id and lift only on a genuine re-join. Older routers without `identity` fall back to the previous mDNS behaviour.
- **Smart Wi-Fi defaults on adoption:** adopting a router turns on Band Steering and the Roaming Assistant at -75 dBm (usteer); making a router the Gateway does the same only when steering was never configured.
- Mesh Wi-Fi steering changes (802.11k/v in `wireless`) now apply with rollback + verified confirm (new backwards-compatible plugin API `ubus.applyVerified`).
- **Overview Speed card** shows a live 60 s WAN throughput graph (same style as Live Monitor) alongside the download/upload numbers. It reads only the WAN device once per second, pauses in background tabs, backs off on errors, and cannot enter a resize/redraw loop; the Overview no longer dumps every device's counters every 5 s.
- Auto-refresh indicators added to the Mesh Wi-Fi card (60 s, refreshes quietly without replacing the card while you interact) and Software → Flux updates (12 h auto-check); Live Monitor's "Last updated" time fixed.
- **Network Segments (verified on 25.12.6):** a segment whose name contains a space (e.g. "Kids Room") had its firewall zone and forwardings silently skipped by fw4, so it lost all isolation while `fw4 check` still passed: zones now always use the identifier `seg_<slug>` and the display name is stored separately (`flux_label`). Wi-Fi-only segments never came up (non-existent, possibly over-long `br-seg_*` device): they now get their own `brs-<slug>` bridge with `bridge_empty`. Editing or deleting a segment could delete another segment's SSIDs/firewall rules when one slug was a prefix of another (`kids` / `kids_room`): ownership is now exact. Deleting a segment left its ports in no VLAN: they now return to the main LAN. Broken existing segments show a **Repair** action. Segment applies use a 60 s router rollback with a 50 s on-screen countdown (they raced at 30/30).
- **Local Network → Add VLAN removed**: the raw bridge-VLAN form switched `br-lan` into VLAN filtering and cut every unlisted LAN port off the main network (verified on 25.12.6). VLANs are now managed only in Network Segments.
- Phones: the notification panel opened partly off-screen (it is now a full-width sheet under the top bar); top-bar icon buttons no longer shrink and Logout is icon-only; the menu drawer closes on any navigation.

Found by testing on two dual-band OpenWrt 25.12.6 routers (Gateway + Adopted/Monitored AP):
- **5 GHz Wi-Fi silently off the air with no Wi-Fi country.** Under the world regulatory domain an AP cannot start on 5 GHz channels 52-177 (e.g. 149: "Could not set channel for kernel driver"), yet netifd reports the radio up and Flux reported success and a clean Config Health. New Config Health rule *Wi-Fi country is not set* (critical when a 5 GHz radio sits on such a channel) with a fix that sets the country (suggested from the time zone; on the Gateway it also syncs Adopted APs). After every Wi-Fi apply, All-Bands create/update and Adopted-AP sync, Flux now checks each SSID with `iwinfo` until it is broadcasting and reports the ones that are not.
- **Adopted AP drift went unreported.** "Out of sync" compared only the `profile_rev` stamp, so an SSID renamed or re-keyed locally (LuCI/SSH) on an Adopted AP was shown as in sync. It is now also flagged when the AP's actual Wi-Fi differs from the Gateway, and *Sync now* restores it.
- **Router removed while offline was stuck "Managed by Gateway".** It never learned it had been removed (or that its Gateway left the mesh), kept read-only Wi-Fi and received no further syncs. New read-only `flux.mesh check_gateway` (authenticated) asks the Gateway, whose public `identity` now answers only whether that exact IP + random join id was removed; Beacons and Wireless on the AP show a banner with a confirmed *Leave mesh*.
- A router that joins a Gateway now drops any tombstone it held for that Gateway (it hid the Gateway if the router was later promoted).
- A Gateway that left the mesh and was made Gateway again kept 802.11r off while its Adopted APs kept it on, breaking roaming between them; promotion now re-enables roaming unless the owner explicitly turned it off.
- Joining with a code that carries no Gateway password pre-filled *this* router's own password as the "Gateway password" and re-set root to it. Only a password carried inside an FM4P code is pre-filled now.
- *Leave mesh* in Mesh Wi-Fi now always asks for confirmation and states what happens (previously only on a Gateway with Adopted APs).
- Local Network: changing only DHCP settings rewrote `network.lan` (reloading netifd) and flattened the 25.12 CIDR list `ipaddr '192.168.1.1/24'` to `ipaddr` + `netmask`, which would drop any extra LAN address in that list. `network.lan` is now left alone unless the address changes, and keeps its format and extra addresses.
- Static routes are stored as the network address the kernel installs (10.20.0.5/24 becomes 10.20.0.0), with a notice.
- Firewall traffic rules: deleting now asks for confirmation and each delete button names its rule for screen readers.
- Port forwarding: a forward created from a preset but with different ports or protocol no longer keeps the preset's name (e.g. "Minecraft" for 18443 → 443).
- Wireless: a notice when the band you are editing also carries the router's Wi-Fi internet uplink (saving restarts that radio and briefly drops the internet).

Segments / VLANs, Services and WAN on the same hardware:
- **"Keep changes" could confirm before the change took effect.** Pressed right after an apply (0.9 s after enabling VLAN mode on hardware), the single reachability probe ran before rpcd had reloaded the network, so a change that later cut access could be confirmed. Keep now waits for the settle time and needs two consecutive successful probes, like the automatic path. Verified on hardware: moving the laptop's own port into a segment cut the laptop off, Keep refused to confirm, and the router rolled back after 60 s.
- **Editing a segment failed with a raw "NOT_FOUND".** It deleted `dhcp_option` even when unset, and rpcd answers UBUS_STATUS_NOT_FOUND for that (verified on 25.12.6). Deleting something already absent now counts as done; any other failure still aborts the apply. The test mock now returns NOT_FOUND like rpcd does.
- **A port taken out of a segment (Off or Trunk) ended up in no VLAN at all** (dead port). It now goes back to the main LAN in the same apply. Ports that already belong to no network are shown on Network Segments with *Return to Main LAN*.
- The segment wizard no longer claims "the port your browser uses is locked": ubus cannot tell which port the browser uses. It now lists the devices seen behind each port and, on the review step, names the devices that will lose the Main LAN. When Next is disabled, the footer says why and jumps to the list of things to fix. Rollback labels now say 60 s, matching the real window.
- **Services:** `uhttpd`, `rpcd`, `network`, `ubus` and `dropbear` can no longer be stopped or disabled at boot from Flux (each would cut access). Every other stop or disable, and restarts of `rpcd`/`network`/`uhttpd`/`wpad`/`firewall`/`dnsmasq`, ask first and state the consequence.
- **Cron: saving a task deleted the rest of the crontab** (comments, `MAILTO=`, `@reboot` entries from LuCI or packages). The file is now re-read and merged; only the edited task changes. `@reboot`-style schedules are listed. Only Flux's own entries (`# flux-wan-probe`, `# flux-speedtest`, `# flux-reboot`) are locked.
- **WAN over a Wi-Fi uplink:** the page offered ISP VLAN, MAC cloning and PPPoE, which have no effect there (silently ignored). It now says the internet comes over Wi-Fi from the named network and hides those options; the router-side save also refuses them. WAN changes now show a before/after review before applying. Choosing ISP DNS removes `peerdns` instead of writing the default.
- **WAN on an access point** showed the LAN address as a "connected WAN" and offered settings and Reconnect for the disabled WAN. It now says the internet comes through the LAN from the Gateway, with a link to Operation Mode.
- **Network Doctor:** a private RFC 1918 WAN address (another router upstream) was reported as the ISP's carrier-grade NAT. CGNAT (100.64.0.0/10) and double NAT are now told apart, each with the right advice. Access points are no longer flagged. BusyBox crond's per-job log lines (logged at error level, including Flux's own 5-minute WAN probe) and hostapd's `rmdir[ctrl_interface]` notice no longer count as errors; they raised a false "critical" on the Adopted AP.
- **Guest and IoT Wi-Fi can now be removed** (previously only created and switched off), with rollback. By default only the Wi-Fi names are removed. Optionally the IP range, DHCP and firewall zone go too, along with forwardings/rules that reference that zone; zones or bridges shared with other networks are never touched.
- Unknown links (e.g. old bookmarks) show "Page not found" with a way back, instead of a developer placeholder.
- Firewall-rule delete buttons name their rule for screen readers; configuration backups are named with the local date.
- **Router names update everywhere at once.** A rename on the Gateway (Administration), on a Beacon via Manage → Admin, or made directly on a node (picked up by the next poll) now shows immediately on Beacons, Manage, Devices, Overview and Config Health. All screens read one shared store (`lib/nodeNames.ts`) instead of their own copies. `flux.mesh` now reports the running hostname rather than a configured-but-unapplied one.
- **802.11v is only written where the Wi-Fi driver supports it.** It is now detected from hostapd's own ubus methods (25.12.6 `wpad-basic-mbedtls` has no `bss_transition_request`), and the Mesh Wi-Fi plugin no longer sets `ieee80211v` / `bss_transition` there. The Smart Wi-Fi card says "802.11r / k (no 802.11v on this wpad)" instead of always claiming r/k/v.
- Collapsed cards (e.g. "Add another router" when hidden) no longer draw a header divider that sticks out past the rounded corners.
- Beacons → Join: the secret field is neutral ("Sync key or Pairing PIN") until a Join code is pasted, then switches automatically.
- Add another router: after a page reload the admin password (memory-only) is gone, so the card fell back to the Pairing PIN with "sign out and back in". You can now re-enter the password in place; it is checked with a short-lived probe login without touching your session.
- `ROUTER=<ip> npm run dev` now really talks to that router. Previously dev always used the built-in mock unless `VITE_MOCK=false` was also set; plain `npm run dev` still uses the mock.
- "Where to verify in LuCI" updated to the OpenWrt 25.12 menus (read from the router's own menus and the 25.12 LuCI app packages). DHCP and DNS are now separate pages (Network → DHCP → Leases, Network → DNS → Hostnames / CNAME / Filter / Forwards). Also: Status → Routing, Status → System Log → Kernel Log, Realtime Graphs → Bandwidth, Firewall → General Settings (zones), System → Administration → HTTP(S) Access, VPN → OpenVPN, Services → UPnP IGD & PCP, Status → Traffic Monitor (vnstat), Services → Bandwidth Monitor (nlbwmon), Services → Tailscale, MultiWAN Manager tab names, and Network → Usteer. The Mesh Wi-Fi page gained the section, and Beacon → Manage shows rows for the active tab.

#### Changed
- **Packet Steering (Traffic & Performance → Packet Steering).** Choose how network work is shared between the CPU cores: Automatic (recommended), All cores or Off. On a router with one core it is off and locked, with a note.
- **Traffic & SQM is now called Traffic & Performance.**
- **Search finds tabs and cards.** Besides pages, it lists every sub tab and card and takes you to the place. "wifi" also finds "Wi-Fi".
- **One way to sign in to access points, on every page.** The same window opens on top of the page you are on. It lists the routers, sends the Gateway password or another one only to those you tick, and asks for a router's own password when it refuses. "New" marks an access point this browser has not signed in to before.
- **Access points stay signed in until you log out,** also those with their own password, and also after they restart. Passwords stay in memory only; after a page reload Flux may ask again if the access point restarted.
- **Channel Scanner:** the Automatic channel card, with its Sign in button, shows at once; it used to wait about 15 seconds for the Wi-Fi scan.
- **Internet status light (LED Config).** One router light shows whether the internet works: green, yellow or red, blinking slowly; or one colour with steady, slow and fast blinking. It is on by default when the router has a free light that fits, and never takes a light with its own LED rule without asking. For this the router pings 1.1.1.1 or 9.9.9.9 every 10 seconds. Adopted APs follow the Gateway.
- **Messages** now appear at the bottom right.
- **"Add another router" asks first how the new router should sign in** (Automatically with the admin password locked by a sync key — recommended — or With a Pairing PIN), then shows only the Join code and the matching Sync key or PIN; nothing is pre-selected, so no password is ever put in a code without an explicit choice.
- **Consistent UI pass.** Page titles and breadcrumbs now come from the navigation itself (no hand-typed, drifting names); the router a device is on uses one badge style everywhere (Gateway blue, Adopted green, Monitored amber); Kick is red and Wake has its own green on every page; "Delete" (not "Remove") for SSIDs and port forwards, "Sync Wi-Fi", "OpenWrt", "Services & Tasks"; one "not installed" card with an Open Software button; Beacons → Manage → Wi-Fi has the same layout as Main Wi-Fi (Share QR, Delete SSID, Revert, Apply, the same toggles) and the same port graphic as the Overview.
- **Charts**: Speed & Uptime and Usage History bars show an instant colour-coded tooltip (download green, upload blue) on hover, tap or keyboard focus; Usage History adds Weekly and Yearly views and matching Today / This week / This month / This year cards; download is green and upload blue everywhere.
- **Top bar** shows the firmware version only (e.g. "OpenWrt 25.12.6"); click it to see the full build for 15 seconds.
- **Accessibility**: every form field has a spoken name (form rows are labelled automatically from their visible label), hub tabs announce the selected tab and stay scrolled into view on phones.
- **Manage → Firewall on an access-point node** says when the node's firewall service is off (the Gateway's firewall protects its devices) instead of listing zones as if they were enforced.
- **"Sign in to <router>" brings you back.** From Parental Controls, the device drawer, Overview ports or Config Health, signing in on that router's Manage page (or cancelling) returns to the page you came from instead of leaving you on Beacons; its back button reads "← Back" meanwhile. One shared mechanism (`openManageForSignIn` / `returnFromSignIn`) replaces the Health-only return.
- **Parental Controls, the device drawer (Overview and Devices) and the Devices table show limits from every signed-in router** and say where a device's limits are kept. When that router is signed out, offline or read-only the controls are disabled with the reason and a "Sign in" button (changes are never queued); a banner lists routers not signed in, because devices they route are invisible until then. Leftover limits on a router a device has left can be removed in one click.
- **Removing a router keeps its internet limits by default**; the dialog counts them and offers "Also delete these limits". A router that leaves on its own keeps them too.
- **Auto-refresh badges count down** from their interval to 0 and restart at every refresh (seconds up to 60, e.g. "60s" … "0s"; longer intervals as "11h 58m"), everywhere including the Mesh Wi-Fi plugin. Each badge uses the same named constant as its timer.
- **Overview → Physical Ports pages through every router**: page 1 is always this router, then each Adopted / Monitored AP (‹ › in the header, wrapping last → first). The title shows the router name in its role colour. A node's ports load through its own signed-in session only while its page is visible; unsigned nodes show *Sign in*. The port drawing is one shared component (`PortRack`).
- **Beacons: new Status column** (Online/Offline, In sync / Out of sync / Syncing…, Not signed in, Update available), separate from Mode; one helper feeds both the table and the phone cards.
- Guest and IoT Wi-Fi: the remove button is the same red **Delete SSID** as on Main Wi-Fi (and All Bands), and Guest Wi-Fi shows the same "Active on 2.4 GHz · 5 GHz off" line as IoT (one shared helper).
- New mandatory project skill **`flux-code-quality`**, registered in CLAUDE.md, AGENTS.md and the session hooks.
- **Throughput colours**: download is now green and upload blue everywhere (Overview Speed card, Live Monitor, Speed & Uptime), from one pair of theme variables (`--rate-down` / `--rate-up`).
- **Overview Speed card**: ↓ / ↑ arrow readings replace the "Download / Upload" boxes, giving the live graph more height; the footer shows the last speed test as ↓ / ↑ with ping and age.
- **Live Monitor**: green ↓ / blue ↑ arrow badges on the rate boxes, table headers and mobile cards.
- **Overview Security + Health**: the Security card now shares its slot with a new Health card (Config Health routers scanned / findings / critical / out-of-sync APs, plus the Network Doctor status). Overview reuses the background Config Health scan and a Network Doctor result cached for 5 minutes (cleared on logout); it never triggers the public-IP lookup. Security now shows sessions centred with a fw4 status and a 2×2 Blocked / Paused / Parental / Limited summary (small count boxes with the label beside them); Health labels are bold and the footer shows the Network Doctor status.
- **Physical Ports LEDs**: amber link lights blink 2×, 4×, 3× and repeat, each port with its own random phase and pace; green activity lights pick one of four patterns at random (two calm ones for idle ports, two busy ones when traffic is seen).
- **Font**: Inter (variable, Latin subset, SIL OFL) is bundled in `src/assets/fonts/` and used everywhere, including chart labels; the system font stack is gone. No network font requests. Characters outside Latin fall back to the browser's default sans-serif.
- Mesh roaming/steering uses `usteer` (replaces `dawn`, which is stopped and disabled when usteer is present).
- **Faster loading**: the login screen loads a ~97 kB entry bundle instead of ~421 kB (the signed-in app is a separate chunk, prefetched while you type); after sign-in the fleet Config Health scan, the 12 h update check and the clock check start only once the first screen has loaded. Screens are cached once loaded (no skeleton flash on revisits; skeletons appear only for loads over 150 ms; failed loads offer Retry) and are prefetched when you hover/focus/touch a menu item or hub tab. Overview and Devices show their last data instantly on revisit and refresh in the background.
- **Network Segments wizard**: 3 steps instead of 6 (Purpose → Connect: Wi-Fi and/or ports → Review). Subnet, VLAN, DHCP and access rules are filled in from the purpose and stay editable under collapsed "Network settings" / "Access rules"; Next is blocked with the step's problems listed inline; tapping outside no longer discards the form; write actions are hidden for read-only accounts.
- **Local Network → Ports & Routes** shows a read-only map of which network each port belongs to, with "Manage in Network Segments".

#### Known limitations
- Removing the last bandwidth limit leaves an empty, accept-all `flux_bw_forward` chain until the next firewall restart (`fw4 reload` flushes rules but keeps chains).
- Parental schedules use each router's own clock and time zone.
- A pre-Adopt backup taken before this release by a Monitored → Adopted upgrade holds the converted (access point) settings; it is replaced the next time that router is upgraded from Monitored.
- A DHCP pool that spans more than one 256-address block is shown read-only on the LAN page; change it in LuCI.
- The "pending changes from LuCI or another session" warning sees only this Flux session's staged edits: rpcd keeps each session's staging separate (verified on 25.12.6), so LuCI's or the command line's uncommitted edits are neither shown nor committed by Flux. Pending edits are tracked per config file.
- After the rollback countdown runs out, Flux reverts and shows the restored values without a separate notice.
- Network Segment, Guest and IoT Wi-Fi names exist only on the Gateway: mesh sync copies Main-LAN Wi-Fi to Adopted APs, not segment/guest/IoT SSIDs.
- Flux cannot see which switch port or IP the browser itself uses (not exposed via ubus); segment changes affecting your own port are protected by the 60 s rollback, not blocked.

## [0.1.0] - 2026-12-07

### Supported OpenWrt Release
- **Minimum & Primary Target**: **OpenWrt 25.12.x** and newer (`apk` package manager, `fw4`/nftables, `rpcd`/`uhttpd`, DSA + `swconfig`).

### Highlights
- **Overview & Devices**: Network Map with physical link speeds (`100M`, `1GbE`, `2.5GbE`, `10GbE`), Devices drawer, static DHCP leases, per-device internet blocking, Wi-Fi kick, Wake-on-LAN, and `⌘K` command palette.
- **Wi-Fi, Mesh & Segments**: Multi-band / All-Bands SSID management, Guest Network, Channel Scanner, Access Point / Repeater modes, `flux-mesh` (`dawn` + `umdns`), and isolated VLAN + Wi-Fi **Network Segments**.
- **WAN, LAN & Traffic**: WAN (`DHCP` / `PPPoE` / `Static` / VLAN), Dual-WAN (`mwan3`), DDNS, IPv6, LAN/DHCP/DNS, interface controls, live throughput monitor, `vnstat2`/`nlbwmon` history, and CAKE SQM QoS.
- **Security & VPN**: `fw4` zone matrix & flow offloading, traffic rules, port forwarding, DMZ, UPnP, Adblock/BanIP, weekly parental schedules, WireGuard server/client/QR, OpenVPN, policy routing (`pbr`), and Tailscale.
- **System, LEDs & Safety**: Full **LED Configuration** (Night Mode, triggers, `netdev` interval/modes, LuCI-style Device selector), USB SMB/DLNA, Services/Cron, Software (`apk` + self-updater), Firmware/Backup, Diagnostics, `flux-readonly` support, external LuCI conflict checks, and timed anti-lockout auto-rollback.
- **Packaging & Demo**: OpenWrt 25.12 `.apk` SDK pipeline (`flux`, `flux-full`, `flux-mesh` with clean `postrm` uninstall), one-line `install.sh`, and static GitHub Pages mock UI demo (`/demo/`).

### Known Limitations
- Multi-router mesh roaming, multi-WAN failover, and live radio/switch edge cases vary by hardware driver and should be validated on target `25.12+` routers alongside `scripts/test/` containers.
