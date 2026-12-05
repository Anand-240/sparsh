// Link quality probe for the table link.
//
// Both phones know the same pseudo-random bits (from a seed). The sender plays
// them as plain on-off keying: 1 = motor on for one symbol, 0 = motor off. The
// receiver counts how many bits it read wrong. Running the probe at several
// symbol lengths shows how fast this pair of phones on this table can go.
//
// A fixed preamble comes first:   1 0 1 0 1 1 0 0
// Its first five runs (on, off, on, off, on-on) are always the same whatever
// the data is, so the receiver uses them to find the start and to measure the
// duration bias: a motor that stops more slowly than it starts makes every
// "on" run read longer and every "off" run shorter by the same amount.

import type { RawSegment } from './decode';
import { mulberry32 } from './study';

export interface ProbeSpec {
  /** Length of one bit, in ms. */
  symbolMs: number;
  /** Number of data bits. */
  bits: number;
  seed: number;
}

export const PROBE_PREAMBLE: readonly number[] = [1, 0, 1, 0, 1, 1, 0, 0];
/** Run lengths, in symbols, of the part of the preamble that never changes. */
const PREAMBLE_RUNS = [1, 1, 1, 1, 2];
/** A preamble run may be off by this share of a symbol and still count. */
const SYNC_TOLERANCE = 0.35;

function bitCount(spec: ProbeSpec): number {
  return Math.max(0, Math.floor(spec.bits));
}

/** Deterministic pseudo-random bits: the same on both phones for the same seed. */
export function probeBits(spec: ProbeSpec): number[] {
  const random = mulberry32(spec.seed);
  return Array.from({ length: bitCount(spec) }, () => (random() < 0.5 ? 0 : 1));
}

/** Preamble, data and, when the data ends in 0, one stop bit so the pattern ends "on". */
function frameBits(spec: ProbeSpec): { bits: number[]; stop: boolean } {
  const bits = [...PROBE_PREAMBLE, ...probeBits(spec)];
  const stop = bits[bits.length - 1] === 0;
  if (stop) bits.push(1);
  return { bits, stop };
}

/** The probe as on/off durations. Equal neighbours merge into one longer segment. */
export function probeSegments(spec: ProbeSpec): RawSegment[] {
  const out: RawSegment[] = [];
  for (const bit of frameBits(spec).bits) {
    const on = bit === 1;
    const last = out[out.length - 1];
    if (last && last.on === on) last.ms += spec.symbolMs;
    else out.push({ on, ms: spec.symbolMs });
  }
  return out;
}

/** Arrays for Android's VibrationEffect.createWaveform(timings, amplitudes, -1). */
export function probeWaveform(spec: ProbeSpec): { timings: number[]; amplitudes: number[] } {
  const segments = probeSegments(spec);
  return {
    timings: segments.map((s) => s.ms),
    amplitudes: segments.map((s) => (s.on ? 255 : 0)),
  };
}

export interface ProbeReading {
  /** False when the preamble was not found; the other fields then describe a total loss. */
  synced: boolean;
  /** Data bits as read (preamble and stop bit removed). */
  received: number[];
  expected: number[];
  /** Fewest wrong, missing or extra bits that explain the difference. */
  errors: number;
  /** errors / expected bits, at most 1. */
  ber: number;
  /** Correct data bits per second of air time, preamble included. */
  bitsPerSecond: number;
  /** How much longer an "on" run reads than it was sent (negative: shorter). */
  biasMs: number;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Same clean-up the decoder does: merge neighbours, drop silence at both ends. */
function tidy(segments: RawSegment[]): RawSegment[] {
  const out: RawSegment[] = [];
  for (const s of segments) {
    if (!(s.ms > 0)) continue;
    const last = out[out.length - 1];
    if (last && last.on === s.on) last.ms += s.ms;
    else out.push({ on: s.on, ms: s.ms });
  }
  while (out.length && !out[0]!.on) out.shift();
  while (out.length && !out[out.length - 1]!.on) out.pop();
  return out;
}

/** Bias if the preamble starts at this run, or null when it does not fit. */
function preambleBias(runs: RawSegment[], from: number, symbolMs: number): number | null {
  if (from + PREAMBLE_RUNS.length >= runs.length) return null;
  const guesses = PREAMBLE_RUNS.map((symbols, i) => {
    const r = runs[from + i]!;
    return r.on ? r.ms - symbols * symbolMs : symbols * symbolMs - r.ms;
  });
  const bias = median(guesses);
  const fits = guesses.every((g) => Math.abs(g - bias) <= SYNC_TOLERANCE * symbolMs);
  // A bias of a whole symbol or more cannot be told apart from different bits.
  return fits && Math.abs(bias) < symbolMs ? bias : null;
}

/** Edit distance: the fewest substitutions, insertions and deletions turning a into b. */
function editDistance(a: number[], b: number[]): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(change, row[j]! + 1, next[j - 1]! + 1));
    }
    row = next;
  }
  return row[b.length]!;
}

/**
 * Read a probe back from sensed on/off durations. Each run is measured on its
 * own, from its own two edges, so a small clock difference between the phones
 * does not add up along the pattern.
 */
export function readProbe(segments: RawSegment[], spec: ProbeSpec): ProbeReading {
  const expected = probeBits(spec);
  const lost: ProbeReading = {
    synced: false,
    received: [],
    expected,
    errors: expected.length,
    ber: expected.length ? 1 : 0,
    bitsPerSecond: 0,
    biasMs: 0,
  };
  if (!(spec.symbolMs > 0)) return lost;
  const runs = tidy(segments);

  // The preamble is normally the very first thing; allow one or two stray pulses before it.
  let from = -1;
  let bias = 0;
  for (let start = 0; start <= 4 && from < 0; start += 2) {
    const found = preambleBias(runs, start, spec.symbolMs);
    if (found !== null) {
      from = start;
      bias = found;
    }
  }
  if (from < 0) return lost;

  const stream: number[] = [];
  for (const r of runs.slice(from)) {
    const ms = r.on ? r.ms - bias : r.ms + bias;
    const symbols = Math.max(1, Math.round(ms / spec.symbolMs));
    for (let i = 0; i < symbols; i++) stream.push(r.on ? 1 : 0);
  }
  const frame = frameBits(spec);
  const received = stream.slice(PROBE_PREAMBLE.length);
  // The pattern always ends "on"; when a stop bit was sent, that last 1 is not data.
  if (frame.stop && received.length > 0) received.pop();

  const errors = Math.min(expected.length, editDistance(received, expected));
  const airSeconds = (frame.bits.length * spec.symbolMs) / 1000;
  return {
    synced: true,
    received,
    expected,
    errors,
    ber: expected.length ? errors / expected.length : 0,
    bitsPerSecond: airSeconds > 0 ? (expected.length - errors) / airSeconds : 0,
    biasMs: bias,
  };
}

/** The fastest symbol length whose bit error rate is acceptable, or null when none is. */
export function chooseSymbolMs(readings: { symbolMs: number; ber: number }[], maxBer: number = 0.05): number | null {
  const good = readings.filter((r) => r.ber <= maxBer).map((r) => r.symbolMs);
  return good.length ? Math.min(...good) : null;
}
