# Package-signing keys

This directory holds the **public** key that signs Flux's OpenWrt 25.12+ `.apk`
package feed. The release workflow publishes it to
<https://ipankajkumar93.github.io/flux/keys/> so routers can verify the feed.

| File | Type | Verifies |
|---|---|---|
| `flux.pem` | EC P-256 (prime256v1) public key, PEM | **apk** packages and `packages.adb` — OpenWrt 25.12+ and newer |

The **private** half must never be committed. It lives only in the
repository's GitHub Actions Secrets, where the release workflow reads it:

| Secret | Contents | Used by |
|---|---|---|
| `APK_KEY` | the EC *private* key PEM (`flux.key.pem`) | `PRIVATE_KEY` → signs `.apk` + `packages.adb` |

`.gitignore` excludes `keys/*.key` and `keys/*.key.pem` as a safety net.

## Generating the keypair (one time, by the maintainer)

Run from the repository root (`openssl` is local):

```sh
# apk keypair — MUST be EC prime256v1. The OpenWrt build derives the public key
# with `openssl ec`, which rejects ed25519/RSA and would fail the whole build.
openssl ecparam -name prime256v1 -genkey -noout -out keys/flux.key.pem
openssl ec -in keys/flux.key.pem -pubout -out keys/flux.pem
```

Then:

1. Add the **private** file as a repository secret
   (Settings → Secrets and variables → Actions → New repository secret):
   `APK_KEY` ← contents of `keys/flux.key.pem`.
2. Commit **only** `keys/flux.pem`.
3. Back the private key up somewhere safe. If it is lost, a new key must be
   issued and every user has to re-trust it — treat it like a root of trust.

Signing is optional: with the secrets unset, the workflow still builds and
publishes unsigned packages (users would then need `--allow-untrusted` for apk).

## One-time repository setup: enable GitHub Pages

The feed is served from GitHub Pages. The workflow token can **deploy** to a
Pages site but is not allowed to **create** one, so enable it once by hand:

**Settings → Pages → Build and deployment → Source: "GitHub Actions"**

Until this is done the `Publish package feed` job fails with
`Create Pages site failed ... Resource not accessible by integration`.

**Then allow release tags to deploy.** Enabling Pages auto-creates a
`github-pages` environment whose default policy only lets the `main` branch
deploy, so the tag-triggered release job is rejected with
`Tag "vX.Y.Z" is not allowed to deploy to github-pages due to environment
protection rules`. Fix once:

**Settings → Environments → github-pages → Deployment branches and tags →
"Selected branches and tags" → Add deployment branch or tag rule → Ref type:
Tag → pattern `v*`**

After both settings, open the failed run in the Actions tab and choose
**Re-run failed jobs** (the build artifacts are still attached, so no new
release is needed), or simply push the next tag.
