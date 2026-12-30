import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFileSync } from 'node:fs';
import { Agent } from 'node:https';
// @ts-expect-error -- plain ESM build script without type declarations
import { onBuildWarning } from './scripts/build-warnings.mjs';
// @ts-expect-error -- plain ESM build script without type declarations
import { withoutMock } from './scripts/no-mock.mjs';

// During `npm run dev`, forward /ubus to a real router so you can develop
// against live data. Point it at your router:  ROUTER=192.168.1.1 npm run dev
const ROUTER = process.env.ROUTER || '192.168.1.1';
// `npm run dev` alone uses the built-in mock router. Naming a ROUTER means "use that router":
// switch the mock off (Vite exposes process.env VITE_* to import.meta.env), unless VITE_MOCK is set.
if (process.env.ROUTER && process.env.VITE_MOCK === undefined) process.env.VITE_MOCK = 'false';

// Without an agent the proxy sends "Connection: close", so every ubus call
// costs the router a full TLS handshake (~150 ms CPU on a small single-core
// router). Keeping the connections open makes dev load match the browser's.
const routerAgent = new Agent({ keepAlive: true, rejectUnauthorized: false });

// App version: prefer APP_VERSION (injected by CI from the git tag),
// falling back to package.json for local builds.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const appVersion = process.env.APP_VERSION || pkg.version;

export default defineConfig({
  plugins: [svelte(), withoutMock(process.env.VITE_MOCK === 'true')],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion)
  },
  // Relative base so the built app can be served from /flux/ as well as /.
  base: './',
  build: {
    // Browser floor (Phase 5, U-X8): color-mix() is used throughout the CSS, so Chrome/Edge 111,
    // Firefox 113, Safari/iOS 16.2 and Samsung Internet 22 (all 2023) are the oldest supported.
    target: ['es2020', 'chrome111', 'edge111', 'firefox113', 'safari16'],
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 400,
    // A lazy import() that splits nothing fails the build (scripts/build-warnings.mjs).
    rolldownOptions: { onwarn: onBuildWarning }
  },
  server: {
    // This computer only: /ubus is forwarded to a real router, so anyone who can open this server reaches
    // that router's sign-in. For a phone or another computer: `npm run dev:lan`.
    host: 'localhost',
    port: 5173,
    strictPort: false,
    proxy: {
      '/ubus': {
        target: `https://${ROUTER}`,
        changeOrigin: true,
        secure: false, // routers ship a self-signed cert
        agent: routerAgent
      }
    }
  }
});
