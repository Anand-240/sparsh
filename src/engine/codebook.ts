// The codebook: which glyph means what, slot by slot.
//
// Design rule for numbers ("bar5"): a long pulse is worth five, a short pulse
// is worth one, longs come first. So 7 is long-short-short. Zero is two longs,
// "ten", as on a rotary dial. No digit needs more than five pulses.
//
// The same glyph may appear in two different slots (for example "LL" is the
// digit zero and the direction "back"). That is safe because a slot is known
// from its position in the frame, exactly like a letter's meaning depends on
// its place in a word.

import type {
  CodebookId,
  Direction,
  Distance,
  Glyph,
  MessageType,
  ReplyValue,
  Urgency,
} from './types';
import { HapticError } from './types';

export const SYNC: Record<Urgency, Glyph> = {
  low: 'L',
  normal: 'LL',
  high: 'LLL',
};

export const CLASS: Record<MessageType, Glyph> = {
  battery: 'SL',
  time: 'LS',
  number: 'SS',
  nav: 'LL',
};

export const DIRECTION: Record<Direction, Glyph> = {
  left: 'LS',
  right: 'SL',
  straight: 'SS',
  back: 'LL',
  arrive: 'LSL',
};

export const DISTANCE: Record<Distance, Glyph> = {
  near: 'S',
  mid: 'SS',
  far: 'SSS',
};

export const REPLY: Record<ReplyValue, Glyph> = {
  repeat: 'S',
  ack: 'SS',
  later: 'SL',
  escalate: 'LLL',
};

export const URGENCIES: Urgency[] = ['low', 'normal', 'high'];
export const DIRECTIONS: Direction[] = ['left', 'right', 'straight', 'back', 'arrive'];
export const DISTANCES: Distance[] = ['near', 'mid', 'far'];
export const REPLIES: ReplyValue[] = ['repeat', 'ack', 'later', 'escalate'];

/** Long = 5, short = 1, longs first. Works for any value from 1 upward. */
function bars(value: number): Glyph {
  return 'L'.repeat(Math.floor(value / 5)) + 'S'.repeat(value % 5);
}

/** Glyph for a single digit 0 to 9. */
export function digitGlyph(digit: number, codebook: CodebookId = 'bar5'): Glyph {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
    throw new HapticError(`Digit must be 0 to 9, got ${digit}`);
  }
  const value = digit === 0 ? 10 : digit;
  return codebook === 'count' ? 'S'.repeat(value) : bars(value);
}

/** Glyph for a clock hour 1 to 12. */
export function hourGlyph(hour12: number, codebook: CodebookId = 'bar5'): Glyph {
  if (!Number.isInteger(hour12) || hour12 < 1 || hour12 > 12) {
    throw new HapticError(`Hour must be 1 to 12, got ${hour12}`);
  }
  return codebook === 'count' ? 'S'.repeat(hour12) : bars(hour12);
}

function barsValue(glyph: Glyph, codebook: CodebookId): number | null {
  if (glyph.length === 0) return null;
  if (codebook === 'count') {
    return /^S+$/.test(glyph) ? glyph.length : null;
  }
  // Canonical bar5 form: all longs, then at most four shorts.
  const match = /^(L*)(S{0,4})$/.exec(glyph);
  if (!match) return null;
  return (match[1] ?? '').length * 5 + (match[2] ?? '').length;
}

/** Digit 0 to 9 for a glyph, or null when the glyph is not a digit. */
export function glyphDigit(glyph: Glyph, codebook: CodebookId = 'bar5'): number | null {
  const value = barsValue(glyph, codebook);
  if (value === null || value < 1 || value > 10) return null;
  return value === 10 ? 0 : value;
}

/** Hour 1 to 12 for a glyph, or null. */
export function glyphHour(glyph: Glyph, codebook: CodebookId = 'bar5'): number | null {
  const value = barsValue(glyph, codebook);
  if (value === null || value < 1 || value > 12) return null;
  return value;
}

/** Reverse lookup in a fixed table. */
export function lookup<K extends string>(table: Record<K, Glyph>, glyph: Glyph): K | null {
  for (const key of Object.keys(table) as K[]) {
    if (table[key] === glyph) return key;
  }
  return null;
}

/** Every glyph that can appear in each slot. Used by the ambiguity check. */
export function slotAlphabets(codebook: CodebookId = 'bar5'): Record<string, Record<string, Glyph>> {
  const digits: Record<string, Glyph> = {};
  for (let d = 0; d <= 9; d++) digits[String(d)] = digitGlyph(d, codebook);
  const hours: Record<string, Glyph> = {};
  for (let h = 1; h <= 12; h++) hours[String(h)] = hourGlyph(h, codebook);
  return {
    sync: { ...SYNC },
    class: { ...CLASS },
    digit: digits,
    hour: hours,
    direction: { ...DIRECTION },
    distance: { ...DISTANCE },
    reply: { ...REPLY },
  };
}

/** "LSS" becomes "long short short", for screen readers and lessons. */
export function spell(glyph: Glyph): string {
  return glyph
    .split('')
    .map((p) => (p === 'L' ? 'long' : 'short'))
    .join(' ');
}
