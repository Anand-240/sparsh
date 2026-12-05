// Accelerometer samples -> on/off durations -> message. The receiving half of
// the "table link": phone A vibrates a pattern, phone B lies on the same table
// and reads its own accelerometer. No radio is involved.
//
// A vibration motor turns at roughly 150 to 250 Hz, a phone accelerometer
// samples at about 200 Hz (sometimes only 50 to 60 Hz), so the motor tone
// itself is aliased and cannot be tracked. What survives is a rise in
// high-frequency energy while the motor is on. The pipeline is:
//
//   1. per axis, subtract a moving average (removes gravity and slow tilt)
//   2. energy = sum of squares over the three axes, plus a share of the
//      squared change across 80 ms (fills the nulls of a slowly beating tone)
//   3. moving RMS of the energy = the envelope
//   4. floor = the quietest stretch, peak = a high percentile; there is a
//      signal only if peak/floor is large enough
//   5. threshold with hysteresis, edges interpolated between samples
//   6. undo the duration bias the smoothing window adds, then debounce
//
// Every window is measured in time, not in sample counts, so irregular
// timestamps and low sample rates are handled by the same code.
//
// Known blind spots, none of which can be repaired on the receiving side:
//   - a motor frequency within a few Hz of a whole multiple of the sample rate
//     aliases to (almost) a constant and step 1 removes it with gravity
//   - a motor that rings on after it is switched off fills the gaps; once the
//     gaps close (about 150 ms of decay time constant at the default tempo)
//     the pattern cannot be read, and a very slow decay can even misread
//   - a sensor that low-pass filters before it decimates to 50 or 60 Hz hides
//     the motor altogether
//   - below 40 Hz there are too few samples per pulse; such data is refused

import { decodeSegments } from './decode';
import type { DecodeResult, RawSegment } from './decode';
import { HapticError } from './types';
import type { CodebookId } from './types';

export interface AccelSample {
  /** Milliseconds on a monotonic clock. */
  t: number;
  /** m/s^2, gravity included. */
  x: number;
  y: number;
  z: number;
}

export interface EnvelopePoint {
  t: number;
  v: number;
}

export interface SenseOptions {
  /** Width of the moving average that is subtracted from each axis, in ms. */
  highPassMs?: number;
  /** Width of the moving RMS, in ms. */
  smoothMs?: number;
  /** Smallest peak/floor ratio (in m/s^2, not in energy) that counts as a signal. */
  minSnr?: number;
  /** "On" bursts shorter than this are dropped. */
  minOnMs?: number;
  /** "Off" gaps shorter than this are filled in. */
  minOffMs?: number;
}

export interface SenseResult {
  /** On/off durations; the first and the last are "on". Empty when there is no signal. */
  segments: RawSegment[];
  /** Sample-clock time of the first on-start and the last on-end. NaN when there is no signal. */
  startT: number;
  endT: number;
  /** Hz, measured from the timestamps (median interval). */
  sampleRate: number;
  /** Envelope levels in m/s^2. Always filled in, signal or not. */
  floor: number;
  peak: number;
  snr: number;
  /** The level the envelope must reach to switch "on". */
  threshold: number;
  /** Downsampled to at most 400 points, for drawing. */
  envelope: EnvelopePoint[];
  hasSignal: boolean;
  /** True when the sample rate is below MIN_SAMPLE_RATE; hasSignal is then always false. */
  tooSlow: boolean;
}

/**
 * Wide enough that a tone aliased down to about 5 Hz still passes (175 Hz
 * sampled at 60 Hz lands there), narrow enough that tilt below 1 Hz is removed.
 */
export const DEFAULT_HIGH_PASS_MS = 200;
export const DEFAULT_SMOOTH_MS = 40;
/**
 * Peak/floor needed when the RMS window holds nine or more samples (200 Hz).
 * In simulation plain noise stayed below 1.8 there. The bar rises
 * automatically at lower sample rates, see analyse().
 */
export const DEFAULT_MIN_SNR = 2.5;
export const DEFAULT_MIN_ON_MS = 45;
export const DEFAULT_MIN_OFF_MS = 45;
export const DEFAULT_QUIET_MS = 2500;
export const DEFAULT_MAX_BUFFER_MS = 70000;
/** Below this measured rate (Hz) nothing is decoded: in simulation it produced wrong messages. */
export const MIN_SAMPLE_RATE = 40;

/** The floor is never taken below this (m/s^2): a real sensor is not quieter. */
const MIN_FLOOR = 0.005;
/**
 * Where the hysteresis thresholds sit between floor (0) and peak (1). These
 * two numbers were chosen on simulated signals (see sim.ts), not on real phones.
 */
const ON_AT = 0.5;
const OFF_AT = 0.4;
/** The floor is the mean envelope of the quietest stretch of this length. */
const QUIET_STRETCH_MS = 200;
/** Samples in the RMS window at which minSnr applies as given. */
const FULL_WINDOW = 9;
/** The lagged-difference term: how far apart the two samples are, and its weight. */
const LAG_MS = 80;
const LAG_WEIGHT = 0.125;
const FLOOR_PERCENTILE = 0.1;
const PEAK_PERCENTILE = 0.95;
const ENVELOPE_POINTS = 400;
/** A frame has at least three glyphs, so fewer pulses than this is a knock, not a message. */
const MIN_PULSES = 3;
/** How much quiet signal the receiver keeps in front of a burst, as a noise reference. */
const IDLE_KEEP_MS = 1000;
/**
 * One or two pulses with at least this much silence next to them are a knock.
 * Inside a frame no gap is this long (the longest is 1040 ms at the slowest
 * tempo), and a repeat of a frame never has fewer than four pulses.
 */
const KNOCK_GAP_MS = 1400;
const KNOCK_PULSES = 2;
/** The receiver looks at its buffer at most this often, however small the batches are. */
const ANALYSE_EVERY_MS = 50;

function isFiniteSample(s: AccelSample): boolean {
  return Number.isFinite(s.t) && Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z);
}

/** Drop broken samples and make sure time runs forward. */
function clean(samples: AccelSample[]): AccelSample[] {
  const out = samples.filter(isFiniteSample);
  for (let i = 1; i < out.length; i++) {
    if (out[i]!.t < out[i - 1]!.t) {
      out.sort((a, b) => a.t - b.t);
      break;
    }
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const at = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[at]!;
}

function medianInterval(t: number[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < t.length; i++) {
    const d = t[i]! - t[i - 1]!;
    if (d > 0) gaps.push(d);
  }
  gaps.sort((a, b) => a - b);
  return percentile(gaps, 0.5);
}

/**
 * Mean of v over the samples whose time lies within half ms of each sample.
 * Also returns how many samples the windows held on average.
 */
function movingMean(t: number[], v: number[], half: number): { mean: number[]; count: number } {
  const n = t.length;
  const mean = new Array<number>(n);
  let lo = 0;
  let hi = 0; // window is [lo, hi)
  let sum = 0;
  let counted = 0;
  for (let i = 0; i < n; i++) {
    const from = t[i]! - half;
    const to = t[i]! + half;
    while (hi < n && t[hi]! <= to) sum += v[hi++]!;
    while (lo < hi && t[lo]! < from) sum -= v[lo++]!;
    mean[i] = sum / (hi - lo);
    counted += hi - lo;
  }
  return { mean, count: n ? counted / n : 0 };
}

function highPass(t: number[], v: number[], half: number): number[] {
  // Take the bulk (gravity) out first so the running sum stays accurate.
  let bulk = 0;
  for (const x of v) bulk += x;
  bulk /= v.length || 1;
  const centred = v.map((x) => x - bulk);
  const { mean } = movingMean(t, centred, half);
  return centred.map((x, i) => x - mean[i]!);
}

/**
 * Mean envelope of the quietest stretch. Unlike a percentile of the whole
 * buffer this stays put when the buffer is mostly vibration: one gap between
 * two glyphs is enough. Null when the buffer is shorter than one stretch.
 */
function quietestStretch(t: number[], env: number[]): number | null {
  const half = QUIET_STRETCH_MS / 2;
  const first = t[0]! + half;
  const last = t[t.length - 1]! - half;
  if (last < first) return null;
  const { mean } = movingMean(t, env, half);
  let best = Infinity;
  for (let i = 0; i < t.length; i++) {
    // Only windows that lie fully inside the buffer.
    if (t[i]! >= first && t[i]! <= last && mean[i]! < best) best = mean[i]!;
  }
  return Number.isFinite(best) ? best : null;
}

function downsample(t: number[], v: number[]): EnvelopePoint[] {
  const n = t.length;
  if (n <= ENVELOPE_POINTS) return t.map((time, i) => ({ t: time, v: v[i]! }));
  const out: EnvelopePoint[] = [];
  for (let b = 0; b < ENVELOPE_POINTS; b++) {
    const from = Math.floor((b * n) / ENVELOPE_POINTS);
    const to = Math.floor(((b + 1) * n) / ENVELOPE_POINTS);
    // Keep the largest value of each bucket so short pulses stay visible.
    let best = from;
    for (let i = from + 1; i < to; i++) if (v[i]! > v[best]!) best = i;
    out.push({ t: t[best]!, v: v[best]! });
  }
  return out;
}

/** Time at which a straight line from (t0, v0) to (t1, v1) crosses level. */
function crossing(t0: number, v0: number, t1: number, v1: number, level: number): number {
  if (v1 === v0) return t1;
  const f = Math.min(1, Math.max(0, (level - v0) / (v1 - v0)));
  return t0 + f * (t1 - t0);
}

interface Run {
  start: number;
  end: number;
}

/**
 * The whole pipeline. Unlike sense() this keeps the segments even when the
 * sensor is too slow to be trusted, so the receiver can still tell that
 * something was played and say why it will not read it.
 */
function analyse(samples: AccelSample[], options: SenseOptions): SenseResult {
  const data = clean(samples);
  const t = data.map((s) => s.t);
  const dt = medianInterval(t);
  const sampleRate = dt > 0 ? 1000 / dt : 0;
  const tooSlow = sampleRate > 0 && sampleRate < MIN_SAMPLE_RATE * 0.99;
  const empty: SenseResult = {
    segments: [],
    startT: NaN,
    endT: NaN,
    sampleRate,
    floor: MIN_FLOOR,
    peak: 0,
    snr: 0,
    threshold: MIN_FLOOR,
    envelope: [],
    hasSignal: false,
    tooSlow,
  };
  if (data.length < 3 || dt <= 0) return empty;

  const minSnr = options.minSnr ?? DEFAULT_MIN_SNR;
  const minOnMs = options.minOnMs ?? DEFAULT_MIN_ON_MS;
  const minOffMs = options.minOffMs ?? DEFAULT_MIN_OFF_MS;
  // A window always spans at least three samples, whatever the sample rate.
  const highHalf = Math.max((options.highPassMs ?? DEFAULT_HIGH_PASS_MS) / 2, 1.5 * dt);
  const smoothHalf = Math.max((options.smoothMs ?? DEFAULT_SMOOTH_MS) / 2, 1.5 * dt);

  const hx = highPass(t, data.map((s) => s.x), highHalf);
  const hy = highPass(t, data.map((s) => s.y), highHalf);
  const hz = highPass(t, data.map((s) => s.z), highHalf);
  const energy = hx.map((x, i) => x * x + hy[i]! * hy[i]! + hz[i]! * hz[i]!);
  // Second look at each axis: the change across LAG_MS. A motor that pushes
  // along one line and aliases to a few Hz makes x*x + y*y + z*z beat, with
  // nulls that look like gaps. Where the slow tone crosses zero its slope is
  // steepest, so this term is large exactly where the first one vanishes.
  let before = 0;
  let after = 0;
  for (let i = 0; i < t.length; i++) {
    while (before < t.length - 1 && t[before]! < t[i]! - LAG_MS / 2) before++;
    while (after < t.length - 1 && t[after]! < t[i]! + LAG_MS / 2) after++;
    const dx = hx[after]! - hx[before]!;
    const dy = hy[after]! - hy[before]!;
    const dz = hz[after]! - hz[before]!;
    energy[i] = energy[i]! + LAG_WEIGHT * (dx * dx + dy * dy + dz * dz);
  }
  const smooth = movingMean(t, energy, smoothHalf);
  const env = smooth.mean.map((e) => Math.sqrt(Math.max(0, e)));

  const sorted = [...env].sort((a, b) => a - b);
  const floor = Math.max(MIN_FLOOR, quietestStretch(t, env) ?? percentile(sorted, FLOOR_PERCENTILE));
  const peak = percentile(sorted, PEAK_PERCENTILE);
  const snr = peak / floor;
  const onLevel = floor + ON_AT * Math.max(0, peak - floor);
  const offLevel = floor + OFF_AT * Math.max(0, peak - floor);
  const result: SenseResult = {
    ...empty,
    floor,
    peak,
    snr,
    threshold: onLevel,
    envelope: downsample(t, env),
  };
  // With few samples in the RMS window the envelope of plain noise is rougher,
  // so the bar is raised: 2.5 becomes about 3.6 when the window holds three.
  const needed = 1 + (minSnr - 1) * Math.sqrt(FULL_WINDOW / Math.min(FULL_WINDOW, Math.max(1, smooth.count)));
  if (snr < needed) return result;

  // Raw edges, where the envelope crosses the two levels.
  const raw: Run[] = [];
  let start = NaN;
  for (let i = 0; i < env.length; i++) {
    const v = env[i]!;
    if (Number.isNaN(start)) {
      if (v >= onLevel) start = i === 0 ? t[0]! : crossing(t[i - 1]!, env[i - 1]!, t[i]!, v, onLevel);
    } else if (v < offLevel) {
      raw.push({ start, end: crossing(t[i - 1]!, env[i - 1]!, t[i]!, v, offLevel) });
      start = NaN;
    }
  }
  if (!Number.isNaN(start)) raw.push({ start, end: t[t.length - 1]! });

  // The RMS window of width w sees a pulse early and lets go of it late. For a
  // clean on/off step the energy reaches a level once a matching share of the
  // window overlaps the pulse, which gives the two shifts below.
  const w = smooth.count * dt;
  const span = peak * peak - floor * floor;
  const share = (level: number) =>
    span > 0 ? Math.min(1, Math.max(0, (level * level - floor * floor) / span)) : 0.5;
  // The lagged term also sees each edge early and late, by an amount that
  // depends on the (unknown) alias frequency: between nothing and
  // LAG_WEIGHT * w per edge. Half of that is taken off, which leaves an error
  // of a few ms either way.
  const lagShift = (w * LAG_WEIGHT) / 2;
  const startShift = w * (0.5 - share(onLevel)) + lagShift;
  const endShift = w * (0.5 - share(offLevel)) + lagShift;
  const runs: Run[] = raw
    .map((r) => ({ start: r.start + startShift, end: r.end - endShift }))
    .filter((r) => r.end > r.start);

  // Debounce: fill short gaps first, then drop short bursts.
  const merged: Run[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < minOffMs) last.end = r.end;
    else merged.push({ ...r });
  }
  const kept = merged.filter((r) => r.end - r.start >= minOnMs);
  if (kept.length === 0) return result;

  const segments: RawSegment[] = [];
  kept.forEach((r, i) => {
    if (i > 0) segments.push({ on: false, ms: r.start - kept[i - 1]!.end });
    segments.push({ on: true, ms: r.end - r.start });
  });
  return {
    ...result,
    segments,
    startT: kept[0]!.start,
    endT: kept[kept.length - 1]!.end,
    hasSignal: true,
  };
}

/** What sense() shows of an analysis: nothing readable when the sensor is too slow. */
function publicView(s: SenseResult): SenseResult {
  return s.tooSlow ? { ...s, segments: [], startT: NaN, endT: NaN, hasSignal: false } : s;
}

/**
 * Find the on/off pattern of a vibration motor in accelerometer samples.
 * floor, peak and snr are real numbers whether or not a signal was found.
 */
export function sense(samples: AccelSample[], options: SenseOptions = {}): SenseResult {
  return publicView(analyse(samples, options));
}

function tooSlowReason(rate: number): string {
  return `The motion sensor is too slow to read a pattern (${Math.round(rate)} Hz, at least ${MIN_SAMPLE_RATE} Hz is needed)`;
}

function decodeSensed(
  s: SenseResult,
  codebook: CodebookId | undefined,
): { result: DecodeResult | null; error: string | null } {
  if (s.tooSlow) return { result: null, error: tooSlowReason(s.sampleRate) };
  if (!s.hasSignal) return { result: null, error: 'No vibration was found in the samples' };
  try {
    // Blind mode: the receiver does not know the tempo of the sender.
    return { result: decodeSegments(s.segments, { codebook }), error: null };
  } catch (error) {
    if (error instanceof HapticError) return { result: null, error: error.message };
    throw error;
  }
}

/** Samples -> message, in one call. Never throws for an unreadable signal. */
export function decodeSamples(
  samples: AccelSample[],
  options: SenseOptions & { codebook?: CodebookId } = {},
): { result: DecodeResult | null; error: string | null; sense: SenseResult } {
  const s = sense(samples, options);
  return { ...decodeSensed(s, options.codebook), sense: s };
}

export type ReceiverEvent =
  | { kind: 'message'; result: DecodeResult; sense: SenseResult }
  | { kind: 'unreadable'; reason: string; sense: SenseResult };

interface Burst {
  segments: RawSegment[];
  startT: number;
  endT: number;
}

function pulseCount(segments: RawSegment[]): number {
  let n = 0;
  for (const s of segments) if (s.on) n++;
  return n;
}

/** Cut a run of segments wherever the silence is at least gapMs long. */
function splitAt(segments: RawSegment[], startT: number, gapMs: number): Burst[] {
  const out: Burst[] = [];
  let at = startT;
  let open: Burst | null = null;
  for (const seg of segments) {
    if (!seg.on && seg.ms >= gapMs) {
      open = null;
    } else {
      if (!open) {
        open = { segments: [], startT: at, endT: at };
        out.push(open);
      }
      open.segments.push(seg);
      open.endT = at + seg.ms;
    }
    at += seg.ms;
  }
  return out;
}

/**
 * Take knocks off the ends of a burst: one or two pulses with a long silence
 * between them and the rest. While the burst is still open only the front is
 * trimmed, because its last piece may be the start of something longer.
 */
function dropKnocks(burst: Burst, stillOpen: boolean): Burst {
  const pieces = splitAt(burst.segments, burst.startT, KNOCK_GAP_MS);
  while (pieces.length > 1 && pulseCount(pieces[0]!.segments) <= KNOCK_PULSES) pieces.shift();
  if (!stillOpen) {
    while (pieces.length > 1 && pulseCount(pieces[pieces.length - 1]!.segments) <= KNOCK_PULSES) pieces.pop();
  }
  const first = pieces[0];
  if (!first) return burst;
  const segments: RawSegment[] = [];
  pieces.forEach((piece, i) => {
    if (i > 0) segments.push({ on: false, ms: piece.startT - pieces[i - 1]!.endT });
    segments.push(...piece.segments);
  });
  return { segments, startT: first.startT, endT: pieces[pieces.length - 1]!.endT };
}

/**
 * Streaming receiver. Feed it samples as they arrive; it emits one event when
 * a burst of vibration has been followed by quietMs of silence, then forgets
 * the samples it used.
 *
 * Knocks (a cup put down, a tap on the table) are one or two pulses standing
 * alone. They are taken off the front and the back of a burst before it is
 * decoded, and a burst that is nothing but knocks gives no event at all.
 */
export class Receiver {
  private readonly options: SenseOptions & { codebook?: CodebookId };
  private readonly quietMs: number;
  private readonly maxBufferMs: number;
  private buffer: AccelSample[] = [];
  /** Result of the last look at the buffer, reused by snapshot(). */
  private last: SenseResult | null = null;
  private lastAt = -Infinity;

  constructor(options: SenseOptions & { quietMs?: number; maxBufferMs?: number; codebook?: CodebookId } = {}) {
    this.options = options;
    // quietMs must be longer than the longest gap inside a repeated frame:
    // repeatGap is 2 * fieldGap, which is 2080 ms at the slowest tempo (unit 260).
    this.quietMs = Math.max(1, options.quietMs ?? DEFAULT_QUIET_MS);
    this.maxBufferMs = Math.max(this.quietMs + IDLE_KEEP_MS, options.maxBufferMs ?? DEFAULT_MAX_BUFFER_MS);
  }

  push(samples: AccelSample[]): ReceiverEvent[] {
    let added = 0;
    for (const s of samples) {
      if (!isFiniteSample(s)) continue;
      this.buffer.push(s);
      added++;
    }
    // Nothing new: nothing can have changed.
    if (added === 0 || this.buffer.length === 0) return [];
    const now = this.buffer[this.buffer.length - 1]!.t;
    // Tiny batches (one sample per call) would redo the whole buffer each time.
    if (this.last && now >= this.lastAt && now - this.lastAt < ANALYSE_EVERY_MS) return [];
    this.dropBefore(now - this.maxBufferMs);

    const s = analyse(this.buffer, this.options);
    this.last = publicView(s);
    this.lastAt = now;
    if (!s.hasSignal) {
      this.dropBefore(now - IDLE_KEEP_MS);
      return [];
    }

    const events: ReceiverEvent[] = [];
    let keepFrom = now - IDLE_KEEP_MS;
    const bursts = splitAt(s.segments, s.startT, this.quietMs);
    bursts.forEach((whole, i) => {
      const done = i < bursts.length - 1 || now - whole.endT >= this.quietMs;
      const burst = dropKnocks(whole, !done);
      if (!done) {
        // Still playing: keep it, with a little silence in front. Knocks that
        // were trimmed off the front are let go, so they cannot pile up.
        keepFrom = Math.min(keepFrom, burst.startT - IDLE_KEEP_MS);
        return;
      }
      if (pulseCount(burst.segments) < MIN_PULSES) return;
      const part: SenseResult = publicView({ ...s, segments: burst.segments, startT: burst.startT, endT: burst.endT });
      const decoded = decodeSensed(part, this.options.codebook);
      if (decoded.result) events.push({ kind: 'message', result: decoded.result, sense: part });
      else events.push({ kind: 'unreadable', reason: decoded.error ?? 'Unreadable', sense: part });
    });
    this.dropBefore(keepFrom);
    return events;
  }

  /** How many samples are held right now. */
  get size(): number {
    return this.buffer.length;
  }

  /**
   * The latest view of the buffer, for a live meter. This is the result push()
   * already worked out (at most 50 ms old), not a second pass over the samples.
   */
  snapshot(): SenseResult {
    return this.last ?? sense(this.buffer, this.options);
  }

  reset(): void {
    this.buffer = [];
    this.last = null;
    this.lastAt = -Infinity;
  }

  private dropBefore(time: number): void {
    let i = 0;
    while (i < this.buffer.length && this.buffer[i]!.t < time) i++;
    if (i > 0) this.buffer = this.buffer.slice(i);
  }
}

/** Samples as CSV text with the header "t_ms,x,y,z", for exporting a recording. */
export function samplesToCsv(samples: AccelSample[]): string {
  const lines = ['t_ms,x,y,z'];
  for (const s of samples) lines.push(`${s.t},${s.x},${s.y},${s.z}`);
  return lines.join('\n') + '\n';
}

/** Read samplesToCsv() text back. The header, blank lines and broken rows are skipped. */
export function samplesFromCsv(text: string): AccelSample[] {
  const out: AccelSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(',');
    if (cells.length < 4 || cells.slice(0, 4).some((c) => c.trim() === '')) continue;
    const [t, x, y, z] = cells.slice(0, 4).map(Number) as [number, number, number, number];
    const sample = { t, x, y, z };
    if (isFiniteSample(sample)) out.push(sample);
  }
  return out;
}
