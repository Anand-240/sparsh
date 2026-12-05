// The way back: the user taps a rhythm on the screen and the app reads it.
// A short press is S, a long press is L, a pause starts the next glyph.
// Human tapping is uneven, so the long/short border can be calibrated per user
// and every decode reports how confident it is.

import { REPLY, glyphDigit, lookup } from './codebook';
import type { CodebookId, Glyph, ReplyMessage } from './types';

/** One press on the tap pad. Times are in ms from any common clock. */
export interface Tap {
  down: number;
  up: number;
}

export interface TapOptions {
  /** Presses at least this long count as long. */
  longFromMs?: number;
  /** A pause at least this long starts a new glyph. */
  slotGapFromMs?: number;
}

export const DEFAULT_LONG_FROM_MS = 280;
export const DEFAULT_SLOT_GAP_FROM_MS = 700;

export interface TapReading {
  glyphs: Glyph[];
  /** 0 to 1. Low when a press sat close to the long/short border. */
  confidence: number;
}

function sorted(taps: Tap[]): Tap[] {
  return taps
    .filter((t) => t.up > t.down)
    .slice()
    .sort((a, b) => a.down - b.down);
}

/** Turn presses into glyphs. */
export function tapsToGlyphs(input: Tap[], options: TapOptions = {}): TapReading {
  const longFrom = options.longFromMs ?? DEFAULT_LONG_FROM_MS;
  const slotGapFrom = options.slotGapFromMs ?? DEFAULT_SLOT_GAP_FROM_MS;
  const taps = sorted(input);
  if (taps.length === 0) return { glyphs: [], confidence: 0 };

  const glyphs: Glyph[] = [''];
  let confidence = 1;
  taps.forEach((tap, i) => {
    const previous = taps[i - 1];
    if (previous && tap.down - previous.up >= slotGapFrom) glyphs.push('');
    const duration = tap.up - tap.down;
    glyphs[glyphs.length - 1] += duration >= longFrom ? 'L' : 'S';
    // Distance from the border, relative to the border. A press of half or
    // double the border length counts as fully confident.
    const margin = duration >= longFrom ? (duration - longFrom) / longFrom : (longFrom - duration) / (longFrom / 2);
    confidence = Math.min(confidence, Math.max(0, Math.min(1, margin)));
  });
  return { glyphs, confidence };
}

export interface ReplyReading {
  glyph: Glyph;
  reply: ReplyMessage | null;
  confidence: number;
}

/** Read a reply. A reply is a single glyph, so pauses are ignored. */
export function decodeReply(taps: Tap[], options: TapOptions = {}): ReplyReading {
  const reading = tapsToGlyphs(taps, { ...options, slotGapFromMs: Infinity });
  const glyph = reading.glyphs[0] ?? '';
  const value = lookup(REPLY, glyph);
  return {
    glyph,
    reply: value ? { type: 'reply', value } : null,
    confidence: value ? reading.confidence : 0,
  };
}

export interface NumberReading {
  glyphs: Glyph[];
  value: number | null;
  confidence: number;
}

/** Read a tapped number: each glyph is one digit, pauses separate the digits. */
export function decodeTappedNumber(
  taps: Tap[],
  options: TapOptions = {},
  codebook: CodebookId = 'bar5',
): NumberReading {
  const reading = tapsToGlyphs(taps, options);
  const digits = reading.glyphs.map((g) => glyphDigit(g, codebook));
  if (digits.length === 0 || digits.length > 3 || digits.some((d) => d === null)) {
    return { glyphs: reading.glyphs, value: null, confidence: 0 };
  }
  return { glyphs: reading.glyphs, value: Number(digits.join('')), confidence: reading.confidence };
}

/**
 * Find a personal long/short border from sample presses: the geometric mean of
 * the user's typical short and typical long press. Returns the default when
 * the samples are missing or not clearly apart.
 */
export function calibrateLongFrom(shortPressesMs: number[], longPressesMs: number[]): number {
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  if (shortPressesMs.length === 0 || longPressesMs.length === 0) return DEFAULT_LONG_FROM_MS;
  const s = mean(shortPressesMs);
  const l = mean(longPressesMs);
  if (!(s > 0) || l < s * 1.5) return DEFAULT_LONG_FROM_MS;
  return Math.round(Math.sqrt(s * l));
}
