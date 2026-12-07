// Token Radar entry point, model radar-4 (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot, accounts for all 758 protocols in it, ranks the
// pre-token launch candidates by implied value, and writes everything the gate reads:
// board.json, the dashboard's data.js, a copy of dashboard/ and screenshots/, and
// dossier.json via the vendored make.fun library. The model lives in lib/model.ts: a
// scale-aware robust fit (TVL exponent 0.60, median centre, capped median category
// offsets, dampened seven-day growth, log-age maturity, residual band), backtested
// leave-one-out against radar-3 on the snapshot's priced live protocols.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory>`);
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);
const c = radar.counts;
if (c.ranked + c.live + c.set_aside !== c.protocols) fail(`accounting does not close: ${c.ranked}+${c.live}+${c.set_aside} != ${c.protocols}`);
if (c.ranked_watchlist_violations !== 0) fail(`${c.ranked_watchlist_violations} ranked rows violate the watchlist heuristics`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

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

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images: hand in 3, the board, a detail view and a filtered view`);
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
}

writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const v4 = radar.validation.radar4;
const v3 = radar.validation.radar3;
const leaders = board.slice(0, 3).map((r) => `#${r.rank} ${r.slug} (${r.tier}) $${r.implied_value_usd.toLocaleString('en-US')}`).join(', ');
process.stdout.write(
  `token radar: ${c.protocols} protocols accounted for: ${c.ranked} ranked (${c.watchlist} watchlist, ${c.early} early, ${c.adjacent} adjacent), ${c.live} live (${c.live_priced} priced), ${c.set_aside} set aside, ${c.ranked_watchlist_violations} ranked watchlist violations\n` +
    `token radar: backtest on ${v4.n} priced live protocols: radar-4 Spearman ${v4.spearman}, Kendall ${v4.kendall}, median APE ${v4.median_ape}, mean log error ${v4.mean_log_error}, band coverage ${v4.band_coverage}, band width ${v4.band_median_width}; radar-3 Spearman ${v3.spearman}, Kendall ${v3.kendall}, median APE ${v3.median_ape}, mean log error ${v3.mean_log_error}, band coverage ${v3.band_coverage}, band width ${v3.band_median_width}\n` +
    `token radar: leaders: ${leaders}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')}, ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
