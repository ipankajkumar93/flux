# Flux — DRAFT Makefile for submission to the official openwrt/packages feed.
#
# This is NOT the Makefile the project's own release CI uses (that one is
# ../Makefile, which assembles a local feed with files/ + a freshly built dist/).
# This draft follows openwrt/packages rules, which differ in two ways that matter:
#
#   1. NO NETWORK AT BUILD TIME. The OpenWRT buildbots are hermetic — you cannot
#      run `npm install` / `vite build` during package compile. So the SPA must
#      already be built. This Makefile therefore fetches a RELEASE TARBALL that
#      ALREADY CONTAINS the prebuilt `dist/` (and the files/ + files-mesh/ trees).
#
#   2. SOURCE IS A PINNED TARBALL, not a git checkout. PKG_SOURCE + PKG_HASH must
#      point at a stable, immutable artifact.
#
# ------------------------------------------------------------------------------
# WHAT YOU MUST DO BEFORE THIS BUILDS (one-time per release):
#
#   A tarball named flux-$(PKG_VERSION).tar.gz must be attached to the
#   GitHub release and contain, at the top level:
#       dist/                         (output of `npm run build`)
#       files/                        (from openwrt/files/)
#       files-mesh/                   (from openwrt/files-mesh/)
#       LICENSE
#   i.e. a "product" tarball, not the plain source archive GitHub auto-generates
#   (that one has no dist/ and the build would serve nothing).
#
#   Build it in CI with something like:
#       npm ci && npm run build
#       mkdir -p pkg/flux-$(VER)
#       cp -r dist LICENSE pkg/flux-$(VER)/
#       cp -r openwrt/files openwrt/files-mesh pkg/flux-$(VER)/
#       tar -C pkg -czf flux-$(VER).tar.gz flux-$(VER)
#   then attach flux-$(VER).tar.gz to the release.
#
#   Get PKG_HASH with:  sha256sum flux-$(VER).tar.gz
# ------------------------------------------------------------------------------

include $(TOPDIR)/rules.mk

PKG_NAME:=flux
PKG_VERSION:=0.1.9
PKG_RELEASE:=1

PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/ipankajkumar93/flux/releases/download/v$(PKG_VERSION)
# Replace with: sha256sum flux-$(PKG_VERSION).tar.gz
PKG_HASH:=0000000000000000000000000000000000000000000000000000000000000000

PKG_MAINTAINER:=Pankaj Kumar (https://pankaj.xyz)
PKG_LICENSE:=GPL-3.0-or-later
PKG_LICENSE_FILES:=LICENSE

# The tarball unpacks to flux-$(PKG_VERSION)/ (the default), so the stock
# PKG_BUILD_DIR is correct; no PKG_SOURCE_SUBDIR override needed.

include $(INCLUDE_DIR)/package.mk

define Package/flux
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Flux web interface (core)
  URL:=https://github.com/ipankajkumar93/flux
  DEPENDS:=+uhttpd +uhttpd-mod-ubus +rpcd +rpcd-mod-file +rpcd-mod-luci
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
  # px5g is a real virtual name (any px5g-* variant satisfies it). There is no
  # such name for the TLS library, so none is listed; see ../Makefile and issue #2.
  DEPENDS:=+flux +rpcd-mod-iwinfo +rpcd-mod-rpcsys +rpcd-mod-luci +px5g +cgi-io +etherwake
  PKGARCH:=all
endef

define Package/flux-full/description
  Meta-package (ships no files of its own — it just pulls in the core UI plus
  the extras below; the small package size is expected). Flux core plus
  Wi-Fi scan/association info, firmware upgrade (rpc-sys + cgi-io), Wake-on-LAN
  (etherwake), and TLS for HTTPS.

  Optional feature screens install their backing package on demand (each
  degrades to an "install X" prompt when absent): QoS -> sqm-scripts,
  Dynamic DNS -> ddns-scripts, UPnP -> miniupnpd-nftables, Dual WAN -> mwan3,
  USB file sharing -> ksmbd (or samba4), media server -> minidlna,
  ad/threat blocking -> adblock/banip, usage history -> vnstat + nlbwmon,
  Tailscale -> tailscale. Mesh Wi-Fi -> the separate 'flux-mesh' package.
endef

define Package/flux-mesh
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=Flux Mesh Wi-Fi (backend)
  URL:=https://github.com/ipankajkumar93/flux
  DEPENDS:=+flux +usteer +umdns +ucode +ucode-mod-fs
  PKGARCH:=all
endef

define Package/flux-mesh/description
  Backend for Flux Mesh Wi-Fi: an rpcd helper (flux.mesh) plus the
  roaming/steering (usteer) and discovery (umdns) daemons. The mesh UI is part of the core
  package and appears as soon as this helper is present. For a wireless 802.11s
  backhaul also install a mesh-capable wpad (e.g. wpad-mesh-mbedtls); a wired
  backhaul needs nothing extra.
endef

# Prebuilt SPA — nothing to compile. (The tarball already contains dist/.)
define Build/Compile
endef

define Package/flux/install
	$(INSTALL_DIR) $(1)/www/flux
	$(CP) $(PKG_BUILD_DIR)/dist/. $(1)/www/flux/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/www/flux-home.html $(1)/www/flux-home.html
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/files/usr/share/rpcd/acl.d/flux.json $(1)/usr/share/rpcd/acl.d/flux.json
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/files/etc/uci-defaults/90-flux $(1)/etc/uci-defaults/90-flux
endef

# Meta-package: no files, just dependencies.
define Package/flux-full/install
	true
endef

define Package/flux-mesh/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/files-mesh/usr/libexec/rpcd/flux.mesh $(1)/usr/libexec/rpcd/flux.mesh
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/files-mesh/etc/uci-defaults/92-flux-mesh $(1)/etc/uci-defaults/92-flux-mesh
endef

$(eval $(call BuildPackage,flux))
$(eval $(call BuildPackage,flux-full))
$(eval $(call BuildPackage,flux-mesh))
