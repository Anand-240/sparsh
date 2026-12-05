// Analyse study CSV files exported from the app.
//
//   npm run analyze -- trials-phone1.csv trials-phone2.csv
//
// Prints, per code: accuracy on the test phase (overall, trained values,
// never-trained values, single digits) with Wilson 95% intervals, pattern
// length, answer time, and the digit confusion matrix. It uses the same
// statistics module as the app, so the numbers match what the phone shows.

import { readFileSync } from 'node:fs';
import { formatProportion, parseCsv, summarize } from '../src/engine/stats.ts';
import type { Trial } from '../src/engine/stats.ts';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: npm run analyze -- <file.csv> [more.csv ...]');
  process.exit(2);
}

let trials: Trial[] = [];
for (const file of files) {
  const rows = parseCsv(readFileSync(file, 'utf8'));
  console.log(`${file}: ${rows.length} answers`);
  trials = trials.concat(rows);
}

// The same answer exported twice (two exports from one phone) is counted once.
const seen = new Set<string>();
trials = trials.filter((t) => {
  const key = [t.participant, t.condition, t.phase, t.index, t.timestamp].join('|');
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

const people = new Set(trials.map((t) => t.participant));
console.log(`\n${people.size} participants, ${trials.length} unique answers\n`);

const NAMES: Record<string, string> = { bar5: 'Sparsh code (long = 5)', count: 'Counting code (baseline)' };
const seconds = (ms: number | null) => (ms === null ? 'no data' : `${(ms / 1000).toFixed(1)} s`);

for (const s of summarize(trials)) {
  console.log(`== ${NAMES[s.condition] ?? s.condition} (${s.participants} participants) ==`);
  console.log(`  Whole value right, test:      ${formatProportion(s.overall)}`);
  console.log(`    values that were trained:   ${formatProportion(s.seen)}`);
  console.log(`    values never trained:       ${formatProportion(s.heldOut)}`);
  console.log(`  Single digits right, test:    ${formatProportion(s.perDigit)}`);
  console.log(`  Whole value right, training:  ${formatProportion(s.train)}`);
  console.log(`  Mean pattern length:          ${seconds(s.meanPatternMs)}`);
  console.log(`  Mean time to answer:          ${seconds(s.meanResponseMs)}`);
  console.log(`  Mean replays per pattern:     ${s.meanReplays === null ? 'no data' : s.meanReplays.toFixed(2)}`);
  console.log('  Digit confusion (rows = played, columns = answered):');
  console.log('        ' + Array.from({ length: 10 }, (_, d) => String(d).padStart(3)).join(''));
  s.confusion.forEach((row, played) => {
    console.log(`     ${played} |` + row.map((n) => (n === 0 ? '  .' : String(n).padStart(3))).join(''));
  });
  console.log('');
}
console.log('Intervals are Wilson 95% intervals. Report them with the numbers; do not report the point value alone.');
