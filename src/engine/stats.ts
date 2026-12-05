// Study data: the trial record, CSV in and out, and the summary statistics.
//
// This file has no runtime imports on purpose, so the analysis script can load
// it directly with Node and produce the same numbers the app shows.

export interface Trial {
  participant: string;
  /** Which code was played: "bar5" is Sparsh, "count" is the naive baseline. */
  condition: string;
  phase: 'train' | 'test';
  index: number;
  /** The two-digit value that was played, 0 to 99. */
  target: number;
  /** True when this value was never shown during training. */
  heldOut: boolean;
  /** What the participant said, or null when they gave up. */
  answer: number | null;
  replays: number;
  responseMs: number;
  patternMs: number;
  unitMs: number;
  device: string;
  timestamp: string;
}

export const CSV_COLUMNS: (keyof Trial)[] = [
  'participant',
  'condition',
  'phase',
  'index',
  'target',
  'heldOut',
  'answer',
  'replays',
  'responseMs',
  'patternMs',
  'unitMs',
  'device',
  'timestamp',
];

function cell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(trials: Trial[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const t of trials) lines.push(CSV_COLUMNS.map((c) => cell(t[c])).join(','));
  return lines.join('\n') + '\n';
}

function splitLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out;
}

export function parseCsv(text: string): Trial[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const header = splitLine(lines[0] ?? '');
  const at = (name: string) => header.indexOf(name);
  for (const column of CSV_COLUMNS) {
    if (at(column) < 0) throw new Error(`CSV is missing the "${column}" column`);
  }
  return lines.slice(1).map((line) => {
    const cells = splitLine(line);
    const get = (name: string) => cells[at(name)] ?? '';
    return {
      participant: get('participant'),
      condition: get('condition'),
      phase: get('phase') === 'train' ? 'train' : 'test',
      index: Number(get('index')),
      target: Number(get('target')),
      heldOut: get('heldOut') === 'true',
      answer: get('answer') === '' ? null : Number(get('answer')),
      replays: Number(get('replays')),
      responseMs: Number(get('responseMs')),
      patternMs: Number(get('patternMs')),
      unitMs: Number(get('unitMs')),
      device: get('device'),
      timestamp: get('timestamp'),
    };
  });
}

export interface Proportion {
  k: number;
  n: number;
  /** k / n, or null when n is 0. */
  p: number | null;
  /** Wilson 95% interval, or null when n is 0. */
  low: number | null;
  high: number | null;
}

/**
 * Wilson score interval for a proportion. It behaves well for small samples
 * and near 0 or 1, unlike the plain "p plus or minus" interval.
 */
export function proportion(k: number, n: number, z: number = 1.96): Proportion {
  if (n <= 0) return { k, n, p: null, low: null, high: null };
  const p = k / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { k, n, p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export function isCorrect(t: Trial): boolean {
  return t.answer !== null && t.answer === t.target;
}

function tens(n: number): number {
  return Math.floor(n / 10) % 10;
}

function ones(n: number): number {
  return n % 10;
}

export interface ConditionSummary {
  condition: string;
  participants: number;
  /** Whole two-digit value right, test phase only. */
  overall: Proportion;
  seen: Proportion;
  heldOut: Proportion;
  /** Single digits right, counting tens and ones separately. */
  perDigit: Proportion;
  train: Proportion;
  meanPatternMs: number | null;
  meanResponseMs: number | null;
  meanReplays: number | null;
  /** confusion[played][answered] over single digits, 10 x 10. */
  confusion: number[][];
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function count(trials: Trial[]): Proportion {
  return proportion(trials.filter(isCorrect).length, trials.length);
}

export function summarize(trials: Trial[]): ConditionSummary[] {
  const conditions = Array.from(new Set(trials.map((t) => t.condition))).sort();
  return conditions.map((condition) => {
    const mine = trials.filter((t) => t.condition === condition);
    const test = mine.filter((t) => t.phase === 'test');
    const confusion = Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => 0));
    let digitsRight = 0;
    let digitsTotal = 0;
    for (const t of test) {
      digitsTotal += 2;
      if (t.answer === null) continue;
      const pairs: [number, number][] = [
        [tens(t.target), tens(t.answer)],
        [ones(t.target), ones(t.answer)],
      ];
      for (const [played, answered] of pairs) {
        confusion[played]![answered]! += 1;
        if (played === answered) digitsRight++;
      }
    }
    return {
      condition,
      participants: new Set(mine.map((t) => t.participant)).size,
      overall: count(test),
      seen: count(test.filter((t) => !t.heldOut)),
      heldOut: count(test.filter((t) => t.heldOut)),
      perDigit: proportion(digitsRight, digitsTotal),
      train: count(mine.filter((t) => t.phase === 'train')),
      meanPatternMs: mean(test.map((t) => t.patternMs)),
      meanResponseMs: mean(test.map((t) => t.responseMs)),
      meanReplays: mean(test.map((t) => t.replays)),
      confusion,
    };
  });
}

/** "83% (20/24, 95% CI 64-93%)" or "no data". */
export function formatProportion(x: Proportion): string {
  if (x.p === null || x.low === null || x.high === null) return 'no data';
  const pct = (v: number) => Math.round(v * 100);
  return `${pct(x.p)}% (${x.k}/${x.n}, 95% CI ${pct(x.low)}-${pct(x.high)}%)`;
}
