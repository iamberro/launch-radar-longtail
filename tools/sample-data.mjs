// Writes the deterministic sample study input to data/sample.json.
// Run from the repository root: node tools/sample-data.mjs [--seed 20261207] [--as-of 2026-12-07]
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSample } from '../lib/sample.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const seed = Number(arg('seed', '20261207'));
const asOf = arg('as-of', '2026-12-07');
const sample = buildSample(seed, asOf);
const out = join(root, 'data', 'sample.json');
writeFileSync(out, `${JSON.stringify(sample, null, 2)}\n`);
const n30 = sample.pools.filter((p) => p.cohort === '30d').length;
const n7 = sample.pools.filter((p) => p.cohort === '7d').length;
process.stdout.write(`sample-data: seed ${seed}, as of ${asOf} — ${sample.pools.length} pools (${n30} in 30d cohorts, ${n7} in 7d cohorts) -> ${out}\n`);
