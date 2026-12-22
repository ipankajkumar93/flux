// `npm run coverage` runs tests/*.test.ts straight from source (no bundle), so coverage maps one
// compiled file to one source file. Each .ts file is compiled on load by esbuild (already a dev
// dependency) with an inline source map. Flux imports are extensionless, as Vite allows: "./x"
// resolves to "./x.ts" (or "./x/index.ts") when the plain specifier does not exist.
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('.') || specifier.startsWith('/')) && context.parentURL?.startsWith('file:')) {
      const path = fileURLToPath(new URL(specifier, context.parentURL));
      if (!existsSync(path)) {
        for (const ext of ['.ts', '/index.ts']) {
          if (existsSync(path + ext)) return nextResolve(specifier + ext, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return nextLoad(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), {
      loader: 'ts',
      format: 'esm',
      target: 'node22',
      sourcemap: 'inline',
      sourcefile: path
    });
    return { format: 'module', source: code, shortCircuit: true };
  }
});
