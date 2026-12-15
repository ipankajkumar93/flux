import { migrate } from 'svelte/compiler';
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.argv[2];
const out = migrate(readFileSync(f, 'utf8'), { filename: f });
writeFileSync(f, out.code);
const tasks = out.code.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => l.includes('@migration-task'));
console.log(`${f}: migrated; ${tasks.length} migration tasks`);
for (const [n, l] of tasks) console.log(`  ${n}: ${l.trim().slice(0, 160)}`);
