# OpenWRT packages for Flux. Build the SPA first (npm run build), copy
# dist/ into ./files/www/flux/, then build in an OpenWRT buildroot/SDK.
#
# Three packages from one source:
#   flux       - minimal core: serve the UI + ubus/auth (HTTP). Tiny.
#   flux-full  - core + Wi-Fi scan, firmware/backup, WoL, HTTPS by default.
#   flux-mesh  - mesh backend (rpcd helper + usteer/umdns); payload in files-mesh/.
# Payload dirs: files/ (core), files-full/ (uci-defaults for -full), files-mesh/.
include $(TOPDIR)/rules.mk

PKG_NAME:=flux
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-or-later
PKG_MAINTAINER:=Pankaj Kumar (https://pankaj.xyz)

include $(INCLUDE_DIR)/package.mk

define Package/flux
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Flux web interface (core)
  URL:=https://github.com/ipankajkumar93/flux
  # Minimal: serve static files + /ubus, with session auth, file ops and Netlink client lookup.
  # ucode-mod-uci/uclient/uloop + ca-bundle: alert sender (secrets stay in-process, TLS verified).
  DEPENDS:=+uhttpd +uhttpd-mod-ubus +rpcd +rpcd-mod-file +rpcd-mod-luci +ucode +ucode-mod-fs +ucode-mod-rtnl +ucode-mod-uci +ucode-mod-uclient +ucode-mod-uloop +ca-bundle
  PKGARCH:=all
endef

define Package/flux/description
  A modern, offline, dual-audience web UI for OpenWRT (an alternative to LuCI).
  Prebuilt static SPA served by uhttpd over ubus/rpcd. HTTP-only minimal install;
  add 'flux-full' (or the individual packages) for HTTPS, Wi-Fi scan and
  firmware/backup.
endef

define Package/flux-full
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Flux web interface (full feature set)
  URL:=https://github.com/ipankajkumar93/flux
  # Pulls the optional capabilities. HTTPS needs a TLS stack + self-signed cert
  # generator. `px5g` is a real virtual name (every px5g-* variant PROVIDES it).
  # The TLS library has NO such name: libustream-{mbedtls,openssl,wolfssl} only
  # provide their own names, so `+libustream-ssl` (tried in 0.1.14) made this
  # package uninstallable everywhere ("cannot find dependency libustream-ssl"),
  # and hard-depending on -mbedtls clashes on openssl/wolfssl images such as
  # FriendlyWrt (issue #2: both own /lib/libustream-ssl.so). So no TLS-library
  # dependency at all: stock images already carry one, and 91-flux-https
  # only turns the HTTPS redirect on when /lib/libustream-ssl.so exists.
  DEPENDS:=+flux +rpcd-mod-iwinfo +rpcd-mod-rpcsys +rpcd-mod-luci +px5g +cgi-io +etherwake
  PKGARCH:=all
endef

define Package/flux-full/description
  Meta-package (pulls in the core UI plus the extras below; the small package
  size is expected). Flux core plus Wi-Fi scan/association info, firmware
  upgrade (rpc-sys + cgi-io), Wake-on-LAN (etherwake), and HTTPS by default
  (self-signed cert via px5g; plain HTTP redirects to HTTPS).

  Optional feature screens install their backing package on demand (each
  degrades to an "install X" prompt when absent): QoS -> sqm-scripts,
  Dynamic DNS -> ddns-scripts, UPnP -> miniupnpd-nftables, Dual WAN -> mwan3,
  USB file sharing -> ksmbd-server (or samba4-server), media server -> minidlna,
  ad/threat blocking -> adblock/banip, usage history -> vnstat2 + nlbwmon.
  Mesh Wi-Fi -> the separate 'flux-mesh' package.
endef

define Package/flux-mesh
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Flux Mesh Wi-Fi (backend)
  URL:=https://github.com/ipankajkumar93/flux
  # Device-side helper for the Mesh Wi-Fi screen (which ships in the core UI and
  # degrades gracefully until this is installed). usteer = seamless 802.11k/v
  # roaming & band steering; umdns = mesh node discovery. For a WIRELESS 802.11s
  # backhaul also install a mesh-capable wpad (e.g. wpad-mesh-mbedtls); wired
  # backhaul and Flux's own wireless backhaul (WDS) need nothing extra.
  # ucode + its fs module do the join code's base64 (no `base64` applet on
  # stock images); both are already installed wherever firewall4 is.
  # curl: signs in to access points only over the HTTPS key they proved (uclient-fetch cannot check a key).
  # ubus/uci/uloop: the wireless backhaul service. It also uses ucode-mod-nl80211, which every router with
  # Wi-Fi has through wifi-scripts; without Wi-Fi it never runs, so it is not pulled in here.
  DEPENDS:=+flux +usteer +umdns +ucode +ucode-mod-fs +ucode-mod-digest +ucode-mod-nl80211 +ucode-mod-rtnl +ucode-mod-socket +ucode-mod-ubus +ucode-mod-uci +ucode-mod-uloop +curl
  PKGARCH:=all
endef

define Package/flux-mesh/description
  Backend for Flux Mesh Wi-Fi: an rpcd helper (flux.mesh) plus the
  roaming/steering (usteer) and discovery (umdns) daemons. The mesh UI is part
  of the core package and appears as soon as this helper is present.
endef

# The SPA is prebuilt with Vite; nothing to compile in the buildroot.
define Build/Compile
endef

define Package/flux/install
	$(INSTALL_DIR) $(1)/www/flux
	$(CP) ./files/www/flux/. $(1)/www/flux/
	# Opt-in "default page": Administration can put this first in uhttpd's
	# index_page list so http://router/ opens Flux (LuCI untouched).
	$(INSTALL_DATA) ./files/www/flux-home.html $(1)/www/flux-home.html
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/flux.json $(1)/usr/share/rpcd/acl.d/flux.json
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.clients $(1)/usr/libexec/rpcd/flux.clients
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.monitor $(1)/usr/libexec/rpcd/flux.monitor
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.history $(1)/usr/libexec/rpcd/flux.history
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.snapshot $(1)/usr/libexec/rpcd/flux.snapshot
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.alerts $(1)/usr/libexec/rpcd/flux.alerts
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.config $(1)/usr/libexec/rpcd/flux.config
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/flux.ddns $(1)/usr/libexec/rpcd/flux.ddns
	$(INSTALL_DIR) $(1)/etc/hotplug.d/dhcp
	$(INSTALL_BIN) ./files/etc/hotplug.d/dhcp/99-flux-newdev $(1)/etc/hotplug.d/dhcp/99-flux-newdev
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/96-flux-ap-roaming $(1)/etc/hotplug.d/iface/96-flux-ap-roaming
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/97-flux-uplink $(1)/etc/hotplug.d/iface/97-flux-uplink
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/97-flux-route $(1)/etc/hotplug.d/iface/97-flux-route
	$(INSTALL_BIN) ./files/etc/hotplug.d/iface/99-flux-wan $(1)/etc/hotplug.d/iface/99-flux-wan
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/90-flux $(1)/etc/uci-defaults/90-flux
	# sysupgrade keep list for Flux state OpenWrt does not keep (U-TD7c1; see AUDIT/FLUX_STATE.md)
	$(INSTALL_DIR) $(1)/usr/libexec/flux
	$(INSTALL_BIN) ./files/usr/libexec/flux/fw-rules.uc $(1)/usr/libexec/flux/fw-rules.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/wifi-sched.uc $(1)/usr/libexec/flux/wifi-sched.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/ap-revive.uc $(1)/usr/libexec/flux/ap-revive.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/uplink-revive.uc $(1)/usr/libexec/flux/uplink-revive.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/default-route.uc $(1)/usr/libexec/flux/default-route.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/tz-watch $(1)/usr/libexec/flux/tz-watch
	$(INSTALL_BIN) ./files/usr/libexec/flux/heal $(1)/usr/libexec/flux/heal
	$(INSTALL_BIN) ./files/usr/libexec/flux/notify $(1)/usr/libexec/flux/notify
	$(INSTALL_BIN) ./files/usr/libexec/flux/usage-save $(1)/usr/libexec/flux/usage-save
	$(INSTALL_BIN) ./files/usr/libexec/flux/run $(1)/usr/libexec/flux/run
	$(INSTALL_BIN) ./files/usr/libexec/flux/dhcp-ask $(1)/usr/libexec/flux/dhcp-ask
	$(INSTALL_BIN) ./files/usr/libexec/flux/auto-channel.uc $(1)/usr/libexec/flux/auto-channel.uc
	$(INSTALL_BIN) ./files/usr/libexec/flux/net-led.uc $(1)/usr/libexec/flux/net-led.uc
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/etc/init.d/flux-usage $(1)/etc/init.d/flux-usage
	$(INSTALL_BIN) ./files/etc/init.d/flux-netled $(1)/etc/init.d/flux-netled
	$(INSTALL_BIN) ./files/etc/init.d/flux-fw $(1)/etc/init.d/flux-fw
	$(INSTALL_DIR) $(1)/usr/share/flux
	$(INSTALL_BIN) ./files/usr/share/flux/fw-include.sh $(1)/usr/share/flux/fw-include.sh
	$(INSTALL_BIN) ./files/usr/share/flux/heal-trigger $(1)/usr/share/flux/heal-trigger
	$(INSTALL_DIR) $(1)/lib/upgrade
	$(INSTALL_DATA) ./files/lib/upgrade/flux.sh $(1)/lib/upgrade/flux.sh
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/flux $(1)/lib/upgrade/keep.d/flux
endef

# Installs TLS/px5g/iwinfo/firmware deps plus first-boot HTTPS uci-defaults.
define Package/flux-full/install
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files-full/etc/uci-defaults/91-flux-https $(1)/etc/uci-defaults/91-flux-https
endef

# Clean up only Flux-owned settings on true uninstall (not upgrade).
define Package/flux/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ] && [ ! -e /www/flux/index.html ]; then
	if uci -q show uhttpd.main.index_page 2>/dev/null | grep -q 'flux-home\.html'; then
		uci -q del_list uhttpd.main.index_page='flux-home.html'
		uci -q commit uhttpd
		/etc/init.d/uhttpd reload 2>/dev/null || true
	fi
	if uci -q get firewall.flux_fw >/dev/null 2>&1; then
		uci -q delete firewall.flux_fw 2>/dev/null || true
		uci -q commit firewall 2>/dev/null || true
	fi
	if command -v nft >/dev/null 2>&1; then
		nft delete table inet flux 2>/dev/null || true
	fi
	if [ -f /etc/nftables.d/flux-bw.nft ]; then
		rm -f /etc/nftables.d/flux-bw.nft 2>/dev/null || true
		/etc/init.d/firewall reload 2>/dev/null || true
	fi
	rm -f /tmp/flux-wan-events.jsonl /tmp/flux-speedtest.jsonl /tmp/flux-wan-probe.state /tmp/flux-wan-probe.notified /tmp/flux-autochan.json /etc/flux/wan-history.json /etc/flux/speed-history.json /etc/flux/heal-manifest.json /etc/flux/heal-report.json /etc/flux/heal-stash.tar.gz /etc/uci-defaults/95-flux-heal 2>/dev/null || true
	rm -rf /tmp/flux-wan-down /var/lock/flux-speedtest.lock /etc/flux/usage /var/run/flux-usage /var/run/flux-netled.cfg /var/run/flux-netled.lock /tmp/flux-netled.json /etc/flux/netled-gateway 2>/dev/null || true
	# Wi-Fi schedule: bring back every SSID the schedule had turned off (names checked like the helper does).
	if [ -f /tmp/flux-wifisched.state ]; then
		for i in $$(tr ',{}' '\n\n\n' < /tmp/flux-wifisched.state | sed -n 's/^[^"]*"\([A-Za-z0-9._-]*\)".*/\1/p'); do ip link set "$$i" up 2>/dev/null || true; done
		rm -f /tmp/flux-wifisched.state
	fi
	if [ -f /etc/crontabs/root ]; then
		# grep -v exits 1 when no lines remain (crontab held only Flux entries); 2 = real error.
		# Flux-owned entries only: connectivity probe, scheduled speed test, scheduled reboot.
		grep -v '# flux-wan-probe\|# flux-speedtest\|# flux-reboot\|# flux-wifisched\|# flux-snapshot\|# flux-alerts-mesh\|# flux-tzwatch\|# flux-usage\|# flux-autochan' /etc/crontabs/root > /tmp/flux-cron.tmp 2>/dev/null
		if [ $$? -le 1 ]; then mv /tmp/flux-cron.tmp /etc/crontabs/root 2>/dev/null || true; else rm -f /tmp/flux-cron.tmp; fi
		/etc/init.d/cron restart 2>/dev/null || true
	fi
	uci -q delete flux.monitor 2>/dev/null || true
	uci -q delete flux.usage 2>/dev/null || true
	uci -q delete flux.autochan 2>/dev/null || true
	uci -q delete flux.netled 2>/dev/null || true
	uci -q commit flux 2>/dev/null || true
	/etc/init.d/rpcd reload 2>/dev/null || true
fi
exit 0
endef

define Package/flux-full/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ] && [ ! -e /etc/uci-defaults/91-flux-https ]; then
	if [ "$$(uci -q get flux.https.changed_redirect)" = "1" ]; then
		uci -q set uhttpd.main.redirect_https='0'
		uci -q commit uhttpd
		/etc/init.d/uhttpd restart 2>/dev/null || true
	fi
	uci -q delete flux.https 2>/dev/null || true
	uci -q commit flux 2>/dev/null || true
fi
exit 0
endef

define Package/flux-mesh/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ] && [ ! -e /usr/libexec/rpcd/flux.mesh ]; then
	rm -f /etc/umdns/flux.json /tmp/flux-mesh-flush 2>/dev/null || true
	rm -rf /etc/flux/pre-adopt /etc/flux/restore-guard /etc/flux/restore-failed 2>/dev/null || true
	rm -f /etc/flux/mesh-keys.json /etc/flux/mesh-key /etc/flux/mesh-removed.json /etc/flux/mesh-peers.json /tmp/flux-mesh-removed.json /tmp/flux-mesh-peers.json 2>/dev/null || true
	# The Gateway's Guest and IoT Wi-Fi goes: without its filter these networks could reach this router.
	if uci -q show network | grep -q '^network\.flux_net_'; then
		for c in wireless network; do
			for s in $$(uci -q show $$c | sed -n "s/^$$c\.\(flux_net_[A-Za-z0-9_]*\)=.*/\1/p"); do uci -q delete $$c.$$s; done
			uci -q commit $$c
		done
		nft delete table inet flux_ap_nets 2>/dev/null; nft delete table netdev flux_ap_nets 2>/dev/null
		rm -f /var/run/flux-ap-nets.*
		ubus call network reload 2>/dev/null; wifi reload 2>/dev/null
	fi
	# wireless.flux_bh_* stays, like the synced Wi-Fi: it is plain WDS, and an access point without a
	# cable would be cut off the moment it is removed.
	uci -q delete flux.mesh 2>/dev/null || true
	uci -q commit flux 2>/dev/null || true
	/etc/init.d/rpcd restart 2>/dev/null || true
	/etc/init.d/umdns restart 2>/dev/null || true
fi
exit 0
endef

# Mesh backend: rpcd helpers + first-boot defaults. (/etc/umdns/flux.json is created
# dynamically from UCI by 92-flux-mesh / flux.mesh so upgrades never overwrite router role.)
define Package/flux-mesh/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files-mesh/usr/libexec/rpcd/flux.mesh $(1)/usr/libexec/rpcd/flux.mesh
	$(INSTALL_BIN) ./files-mesh/usr/libexec/rpcd/flux.ap $(1)/usr/libexec/rpcd/flux.ap
	$(INSTALL_DIR) $(1)/usr/libexec/flux $(1)/etc/hotplug.d/iface
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/mesh-guard $(1)/usr/libexec/flux/mesh-guard
	$(INSTALL_BIN) ./files-mesh/etc/hotplug.d/iface/98-flux-mesh-guard $(1)/etc/hotplug.d/iface/98-flux-mesh-guard
	# Wireless backhaul: does nothing until /etc/config/wireless has its networks (flux_bh_*).
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/backhaul.uc $(1)/usr/libexec/flux/backhaul.uc
	$(INSTALL_DATA) ./files-mesh/usr/libexec/flux/backhaul-rules.uc $(1)/usr/libexec/flux/backhaul-rules.uc
	$(INSTALL_BIN) ./files-mesh/etc/init.d/flux-backhaul $(1)/etc/init.d/flux-backhaul
	# Roaming service: gives usteer the names of Wi-Fi networks that started late.
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/roam-names.uc $(1)/usr/libexec/flux/roam-names.uc
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/roam-leftover.uc $(1)/usr/libexec/flux/roam-leftover.uc
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/mesh-pair.uc $(1)/usr/libexec/flux/mesh-pair.uc
	$(INSTALL_BIN) ./files-mesh/etc/init.d/flux-roam $(1)/etc/init.d/flux-roam
	# The Gateway's Guest and IoT Wi-Fi on an Adopted AP: does nothing until the settings have flux_net_*.
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/ap-nets.uc $(1)/usr/libexec/flux/ap-nets.uc
	$(INSTALL_BIN) ./files-mesh/usr/libexec/flux/ap-nets-ask $(1)/usr/libexec/flux/ap-nets-ask
	$(INSTALL_BIN) ./files-mesh/etc/init.d/flux-ap-nets $(1)/etc/init.d/flux-ap-nets
	$(INSTALL_BIN) ./files-mesh/etc/hotplug.d/iface/97-flux-ap-nets $(1)/etc/hotplug.d/iface/97-flux-ap-nets
	# Login-free `flux.mesh identity` only (live leave/re-join detection by the Gateway).
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json $(1)/usr/share/rpcd/acl.d/flux-mesh-public.json
	$(INSTALL_DIR) $(1)/etc/umdns
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files-mesh/etc/uci-defaults/92-flux-mesh $(1)/etc/uci-defaults/92-flux-mesh
endef

$(eval $(call BuildPackage,flux))
$(eval $(call BuildPackage,flux-full))
$(eval $(call BuildPackage,flux-mesh))
