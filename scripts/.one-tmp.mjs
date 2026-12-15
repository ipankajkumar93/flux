import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
const f = process.argv[2];
await build({ entryPoints:[f], outfile:'.tmp-one/t.mjs', bundle:true, platform:'node', format:'esm', target:'node18', packages:'external' });
try { execFileSync(process.execPath, ['--test','--test-reporter=dot','.tmp-one/t.mjs'], { stdio:'inherit' }); } catch { process.exitCode=1 }
