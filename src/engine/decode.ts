// Pattern -> message. The reverse of the compiler.
//
// The decoder reads nothing but on/off durations, the same thing a hand feels.
// It can work with a known timing profile, or "blind": it then works out the
// tempo from the pattern itself, the way a listener would.

import { fromGlyphs } from './frame';
import type { CodebookId, Glyph, Message, TimingProfile } from './types';
import { HapticError } from './types';

export interface RawSegment {
  on: boolean;
  ms: number;
}

export interface DecodeResult {
  glyphs: Glyph[];
  message: Message;
  /** How many times the frame was played. */
  repeats: number;
}

interface Thresholds {
  longFrom: number;
  slotGapFrom: number;
  repeatGapFrom: number;
}

function knownThresholds(t: TimingProfile): Thresholds {
  const widestInner = t.group ? t.groupGap : t.intraGap;
  return {
    longFrom: (t.unit * (1 + t.longRatio)) / 2,
    slotGapFrom: (widestInner + t.fieldGap) / 2,
    repeatGapFrom: (t.fieldGap + t.repeatGap) / 2,
  };
}

/**
 * Work the thresholds out from the pattern alone. This relies on two facts the
 * grammar guarantees: every frame has at least one short and one long pulse,
 * and at least one gap inside a glyph.
 */
function inferThresholds(segments: RawSegment[]): Thresholds {
  const ons = segments.filter((s) => s.on).map((s) => s.ms);
  const offs = segments.filter((s) => !s.on).map((s) => s.ms);
  if (ons.length === 0 || offs.length === 0) throw new HapticError('Pattern is too short to decode');
  const shortest = Math.min(...ons);
  const longest = Math.max(...ons);
  const smallestGap = Math.min(...offs);
  const slotGapFrom = smallestGap * 2.4;
  const slotGaps = offs.filter((g) => g >= slotGapFrom);
  const smallestSlotGap = slotGaps.length ? Math.min(...slotGaps) : Infinity;
  return {
    longFrom: Math.sqrt(shortest * longest),
    slotGapFrom,
    repeatGapFrom: smallestSlotGap * 1.5,
  };
}

/** Merge neighbours of the same kind and drop empty or leading/trailing silence. */
function tidy(segments: RawSegment[]): RawSegment[] {
  const out: RawSegment[] = [];
  for (const s of segments) {
    if (s.ms <= 0) continue;
    const last = out[out.length - 1];
    if (last && last.on === s.on) last.ms += s.ms;
    else out.push({ on: s.on, ms: s.ms });
  }
  while (out.length && !out[0]!.on) out.shift();
  while (out.length && !out[out.length - 1]!.on) out.pop();
  return out;
}

/** Split on/off durations into frames of glyphs. */
export function segmentsToGlyphs(input: RawSegment[], timing?: TimingProfile): Glyph[][] {
  const segments = tidy(input);
  if (segments.length === 0) throw new HapticError('Pattern is empty');
  const t = timing ? knownThresholds(timing) : inferThresholds(segments);

  const frames: Glyph[][] = [[]];
  let glyph = '';
  for (const s of segments) {
    const frame = frames[frames.length - 1]!;
    if (s.on) {
      glyph += s.ms >= t.longFrom ? 'L' : 'S';
    } else if (s.ms >= t.repeatGapFrom) {
      frame.push(glyph);
      glyph = '';
      frames.push([]);
    } else if (s.ms >= t.slotGapFrom) {
      frame.push(glyph);
      glyph = '';
    }
  }
  frames[frames.length - 1]!.push(glyph);
  return frames;
}

/**
 * Decode on/off durations into a message. When the frame was repeated, every
 * repeat must agree, otherwise the pattern is rejected as damaged.
 */
export function decodeSegments(
  segments: RawSegment[],
  options: { timing?: TimingProfile; codebook?: CodebookId } = {},
): DecodeResult {
  const frames = segmentsToGlyphs(segments, options.timing);
  const first = frames[0]!;
  for (const other of frames.slice(1)) {
    if (other.join('|') !== first.join('|')) {
      throw new HapticError('The repeats of this pattern do not match');
    }
  }
  return {
    glyphs: first,
    message: fromGlyphs(first, options.codebook ?? 'bar5'),
    repeats: frames.length,
  };
}

/** Decode an Android waveform (timings plus amplitudes; amplitude 0 means off). */
export function decodeWaveform(
  timings: number[],
  amplitudes: number[],
  options: { timing?: TimingProfile; codebook?: CodebookId } = {},
): DecodeResult {
  if (timings.length !== amplitudes.length) throw new HapticError('timings and amplitudes differ in length');
  return decodeSegments(
    timings.map((ms, i) => ({ ms, on: (amplitudes[i] ?? 0) > 0 })),
    options,
  );
}
