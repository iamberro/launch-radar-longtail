// Launch Radar: Long Tail Survival Edition — build entrypoint (Node 22, standard library only).
//
// Reads a study input (sample or live pools with daily closes), scores it with the survival
// model in lib/survival.ts plus the peer-multiple model in lib/model.ts, and writes the
// ranked survivors board to <output>/board.json and the dashboard's data to <output>/data.js,
// then copies this repository's dashboard/ into <output>.
//
//   node main.ts --input data/sample.json --output out
//   node main.ts --input data/live-cohorts.json --output out

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudy, dataScript, parseStudyInput, studyIssue } from './lib/survival.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputFile = arg('input', join(here, 'data', 'sample.json'));
if (!existsSync(inputFile)) {
  process.stderr.write(`longtail: no input at ${inputFile}: pass --input <study.json> (tools/sample-data.mjs or tools/fetch.mjs writes one)\n`);
  process.exit(2);
}
const out = arg('output', join(here, 'out'));

const input = parseStudyInput(readFileSync(inputFile, 'utf8'));
const study = buildStudy(input);
const issue = studyIssue(study);
if (issue !== null) {
  process.stderr.write(`longtail: the study fails its own gate: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify(study, null, 2)}\n`);
writeFileSync(join(out, 'data.js'), dataScript(study));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));

const n30 = study.overall.n30;
process.stdout.write(
  `longtail: ${study.source} study as of ${study.as_of} — ${study.overall.pools} pools, ${study.launchpads.length} launchpads\n` +
    `longtail: 30d cohort ${n30} pools — alive ${study.overall.alive30_pct}% · above launch ${study.overall.above_launch_30d_pct}% · rug rate ${study.overall.rug_rate_30d_pct}% · median time-to-rug ${study.overall.median_ttr_days ?? 'n/a'}d\n` +
    `longtail: survivors board ${study.survivors.length} rows, global FDV/reserve median ${study.global_median}x\n` +
    `longtail: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')} and ${join(out, 'dashboard')} (${dashFiles.length} files)\n`,
);
