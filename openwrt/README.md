# Packaging Flux for OpenWrt

Flux ships as a prebuilt static SPA served by `uhttpd`, talking to `ubus`/`rpcd`.
Three packages are built from one source:

| Package | What it adds | Typical footprint* |
|---|---|---|
| **`flux`** | Core: serve the UI + `/ubus`, session auth, file ops. **HTTP only.** | 765.5 KB plain SPA assets (`276.5 KB` gzipped across 72 files, smaller on SquashFS/UBIFS storage) + core `uhttpd`/`rpcd` deps |
| **`flux-full`** | Core **+** Wi-Fi scan, firmware/backup, WoL, **HTTPS by default** | + TLS/cert & utility deps (`px5g`, `rpcd-mod-iwinfo`, `rpcd-mod-rpcsys`, `cgi-io`, `etherwake`) |
| **`flux-mesh`** | Core **+** Mesh Wi-Fi (`flux.mesh` rpcd helper, `usteer`, `umdns`, `ucode`) | + mesh roaming/discovery daemons & script (`flux.mesh`) |

\* Raw asset sizes shown for `dist/` before SquashFS/UBIFS filesystem compression on router storage. Don't pre-gzip into the package — stock `uhttpd` won't serve precompressed files and the overlay/SquashFS filesystem already compresses them.

## 1. Build the SPA

```sh
npm install
npm run build                 # -> dist/   (ship these plain files)
# optional, only for an nginx front-end with gzip_static:
npm run build:gz              # also writes dist/**/*.gz
```

## 2. Stage files for manual SDK builds

> Note: `./scripts/test/build-apk.sh` and GitHub Actions stage `dist/` into a temporary feed directory automatically so `openwrt/files/www/flux/` stays clean in git. Only copy manually if you are compiling directly inside a local OpenWrt SDK/buildroot tree:

```sh
mkdir -p openwrt/files/www/flux
cp -r dist/* openwrt/files/www/flux/     # plain assets; skip *.gz for .apk
```

`openwrt/files/` also contains:
- `usr/share/rpcd/acl.d/flux.json` — ACL groups `flux` (full) and `flux-readonly`.
- `etc/uci-defaults/90-flux` — sets uhttpd's `/ubus` prefix on first boot.
- `www/flux-home.html` — the optional landing page used by the "default page" toggle.

Sibling payload directories: `openwrt/files-full/` (`91-flux-https`, the HTTPS redirect for `flux-full`) and `openwrt/files-mesh/` (the `flux.mesh` rpcd helper + `92-flux-mesh`).

## 3. Build the packages (OpenWrt SDK or buildroot)

Copy the `openwrt/` folder as `package/flux` in an OpenWrt tree (or SDK), then:

```sh
make package/flux/compile V=s      # builds flux, flux-full and flux-mesh
```

Or use the Docker SDK helper directly from this repository:

```sh
npm run build
./scripts/test/build-apk.sh 0.1.0 /tmp/flux-apk   # OpenWrt 25.12+ (.apk)
```

Produces `flux-*.apk` (core), `flux-full-*.apk`, and `flux-mesh-*.apk` for **OpenWrt 25.12+ and future releases (`apk`)**.

## 4. Install & Uninstall

Quick one-line installer (recommended — installs Flux + Flux Mesh together):

```sh
wget -qO- https://ipankajkumar93.github.io/flux/install.sh | sh
```

Or manual `apk` commands (OpenWrt 25.12+):

```sh
apk update && apk add --upgrade flux-full flux-mesh
```

Complete uninstall (leaves LuCI & unrelated OpenWrt configs untouched):

```sh
apk del flux flux-full flux-mesh
```

Package `postrm` hooks clean up Flux-owned settings (`flux-home.html` in `uhttpd.main.index_page`, Flux-enabled `redirect_https`, and `/etc/config/flux` entries) on removal without touching LuCI or pre-existing HTTPS settings.

The core package is HTTP-only. `flux-full` pulls in TLS + `px5g` and its
`uci-defaults` turns on uhttpd's HTTP→HTTPS redirect (307), using the self-signed
certificate uhttpd generates on first boot — same as `luci-ssl`. The redirect is
only enabled if uhttpd already has a `listen_https` entry, so it cannot lock you
out. To go back to plain HTTP: `uci set uhttpd.main.redirect_https=0; uci commit
uhttpd; /etc/init.d/uhttpd restart`.

## 5. ACL Groups (`/etc/config/rpcd`)

On stock OpenWrt images where `root` already carries the superuser `'*'` ACL grant, Flux works immediately with your router's `root` password. If your `/etc/config/rpcd` restricts `root` (or you want a dedicated/read-only Flux account), assign the `flux` or `flux-readonly` ACL group:

```
config login
    option username 'root'
    option password '$p$root'    # reads the hash from /etc/shadow
    list read  'flux'
    list write 'flux'
```

Then `/etc/init.d/rpcd restart`.

The `flux` group grants UCI access to an explicit list of configs (network,
wireless, firewall, dhcp, system, uhttpd, dropbear, flux and the optional
feature packages; never `rpcd` or `luci`) and an allow-list of exact files and
command lines (a few narrow globs) — no shell, no `file.list`/`remove`, no
`rpc-sys factory`.

**The `flux` group is root-equivalent.** It can write root's crontab and
`authorized_keys` and run `apk add/del`. rpcd matches exec grants with
`fnmatch`, where `*` also matches spaces and dashes, so a pattern such as
`/usr/bin/apk add [!-]*` only constrains the first argument. Assign `flux`
only to the router administrator; use `flux-readonly` for everyone else. `flux-readonly` gets dashboards/logs only and cannot read
configs that hold credentials (see [`files/usr/share/rpcd/acl.d/flux.json`](files/usr/share/rpcd/acl.d/flux.json)).

## Coexisting with LuCI

Both read the same UCI config, so Flux installs safely alongside LuCI. Serve
Flux at `/flux/` (or make it the default document root) and keep LuCI at
`/cgi-bin/luci` as a fallback while Flux matures.

## Dev against a real router

```sh
ROUTER=192.168.1.1 npm run dev
```

Vite proxies `/ubus` to `https://$ROUTER` (self-signed cert accepted), so the dev
server drives the live router.
