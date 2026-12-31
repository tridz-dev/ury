// Raw colours (palette classes such as `text-gray-500`, and hex values) may only
// go down. Compares each source file with raw-colours.baseline.json.
//
//   node pos/scripts/check-raw-colours.mjs            check
//   node pos/scripts/check-raw-colours.mjs --update   record lower counts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIRS = ['pos/src', 'serve/src', 'mosaic/src'];
const BASELINE = join(ROOT, 'pos/scripts/raw-colours.baseline.json');

const PALETTE =
  '(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)';
const RAW = new RegExp(
  `\\b(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|from|via|to|fill|stroke|divide|outline|shadow|placeholder|accent|caret|decoration)-${PALETTE}-\\d{2,3}\\b` +
    `|#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6})\\b|(?<=['"\\[:] ?)#[0-9a-fA-F]{3}\\b`,
  'g',
);

export const countText = (text) => text.match(RAW)?.length ?? 0;

export function countFiles() {
  const counts = {};
  for (const dir of DIRS) {
    for (const entry of readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(tsx?|vue)$/.test(entry.name) || /\.test\./.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const n = countText(readFileSync(path, 'utf8'));
      if (n) counts[relative(ROOT, path)] = n;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export const readBaseline = () => JSON.parse(readFileSync(BASELINE, 'utf8'));

/** Files with more raw colours than recorded. A new file is recorded as zero. */
export const increases = (counts, baseline) =>
  Object.entries(counts)
    .filter(([file, n]) => n > (baseline[file] ?? 0))
    .map(([file, n]) => `${file}: ${baseline[file] ?? 0} -> ${n}`);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const counts = countFiles();
  const update = process.argv.includes('--update');
  let baseline;
  try {
    baseline = readBaseline();
  } catch (error) {
    if (!update || error.code !== 'ENOENT') throw error;
    baseline = counts;
  }
  const worse = increases(counts, baseline);
  const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  if (worse.length) {
    console.error(`Raw colours went up. Use design tokens.\n${worse.join('\n')}`);
    process.exit(1);
  }
  if (update) writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`Raw colours: ${total(counts)} (recorded ${total(update ? counts : baseline)})`);
}
