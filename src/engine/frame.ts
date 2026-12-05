// Message <-> frame. This is the grammar of the language:
//
//   frame   = SYNC  CLASS  payload
//   SYNC    = urgency (one, two or three long knocks)
//   CLASS   = what kind of message follows
//   payload = battery: digit{1,3} | time: hour digit [digit]
//           | number: digit{1,3}  | nav: direction [distance]
//
// The payload length is part of the meaning (one battery digit = "about 70",
// two = "73"), so nothing needs a separate flag.

import {
  CLASS,
  DIRECTION,
  DISTANCE,
  SYNC,
  digitGlyph,
  glyphDigit,
  glyphHour,
  hourGlyph,
  lookup,
} from './codebook';
import type {
  CodebookId,
  Frame,
  Glyph,
  Message,
  MessageType,
  Slot,
  Urgency,
} from './types';
import { HapticError } from './types';

function int(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HapticError(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function oneOf<T extends string>(name: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new HapticError(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

const URGENCY_VALUES = ['low', 'normal', 'high'] as const;
const DETAIL_VALUES = ['exact', 'coarse'] as const;
const DIRECTION_VALUES = ['left', 'right', 'straight', 'back', 'arrive'] as const;
const DISTANCE_VALUES = ['near', 'mid', 'far'] as const;

/**
 * Check a message that came from outside (a link, a QR code, another app) and
 * return it in canonical form: the exact message a listener would decode from
 * the pattern. Throws HapticError with a readable reason when it is invalid.
 */
export function canonical(input: unknown): Message {
  if (typeof input !== 'object' || input === null) {
    throw new HapticError('Message must be a JSON object');
  }
  const m = input as Record<string, unknown>;
  const urgency: Urgency =
    m.urgency === undefined ? 'low' : oneOf('urgency', m.urgency, URGENCY_VALUES);
  const detail = m.detail === undefined ? 'exact' : oneOf('detail', m.detail, DETAIL_VALUES);

  switch (m.type) {
    case 'battery': {
      const value = int('battery value', m.value, 0, 100);
      if (detail === 'coarse') {
        return { type: 'battery', value: Math.min(9, Math.floor(value / 10)) * 10, urgency, detail };
      }
      return { type: 'battery', value, urgency, detail };
    }
    case 'time': {
      const hour = int('hour', m.hour, 0, 23);
      const minute = int('minute', m.minute, 0, 59);
      const hour12 = hour % 12 === 0 ? 12 : hour % 12;
      if (detail === 'coarse') {
        return { type: 'time', hour: hour12, minute: Math.floor(minute / 10) * 10, urgency, detail };
      }
      return { type: 'time', hour: hour12, minute, urgency, detail };
    }
    case 'number': {
      return { type: 'number', value: int('number value', m.value, 0, 999), urgency };
    }
    case 'nav': {
      const direction = oneOf('direction', m.direction, DIRECTION_VALUES);
      if (direction === 'arrive') return { type: 'nav', direction, urgency };
      const distance = oneOf('distance', m.distance, DISTANCE_VALUES);
      return { type: 'nav', direction, distance, urgency };
    }
    default:
      throw new HapticError('type must be one of: battery, time, number, nav');
  }
}

function digitSlots(digits: number[], codebook: CodebookId, names: string[]): Slot[] {
  return digits.map((d, i) => ({
    name: 'digit' as const,
    glyph: digitGlyph(d, codebook),
    label: `${names[i] ?? 'digit'} ${d}`,
  }));
}

const PLACE_NAMES: Record<number, string[]> = {
  1: ['ones'],
  2: ['tens', 'ones'],
  3: ['hundreds', 'tens', 'ones'],
};

/** Build the frame for a message. */
export function toFrame(input: unknown, codebook: CodebookId = 'bar5'): Frame {
  const m = canonical(input);
  const urgency = m.urgency ?? 'low';
  const slots: Slot[] = [
    { name: 'sync', glyph: SYNC[urgency], label: `start, ${urgency} urgency` },
    { name: 'class', glyph: CLASS[m.type], label: m.type },
  ];

  switch (m.type) {
    case 'battery': {
      if (m.detail === 'coarse') {
        slots.push(...digitSlots([m.value / 10], codebook, ['tens']));
      } else if (m.value === 100) {
        slots.push(...digitSlots([1, 0, 0], codebook, PLACE_NAMES[3]!));
      } else {
        slots.push(...digitSlots([Math.floor(m.value / 10), m.value % 10], codebook, PLACE_NAMES[2]!));
      }
      break;
    }
    case 'time': {
      slots.push({ name: 'hour', glyph: hourGlyph(m.hour, codebook), label: `hour ${m.hour}` });
      const tens = Math.floor(m.minute / 10);
      if (m.detail === 'coarse') {
        slots.push(...digitSlots([tens], codebook, ['minute tens']));
      } else {
        slots.push(...digitSlots([tens, m.minute % 10], codebook, ['minute tens', 'minute ones']));
      }
      break;
    }
    case 'number': {
      const digits = String(m.value).split('').map(Number);
      slots.push(...digitSlots(digits, codebook, PLACE_NAMES[digits.length]!));
      break;
    }
    case 'nav': {
      slots.push({ name: 'direction', glyph: DIRECTION[m.direction], label: m.direction });
      if (m.distance) {
        slots.push({ name: 'distance', glyph: DISTANCE[m.distance], label: m.distance });
      }
      break;
    }
  }
  return { slots };
}

function digitsOf(glyphs: Glyph[], codebook: CodebookId): number[] {
  return glyphs.map((g) => {
    const d = glyphDigit(g, codebook);
    if (d === null) throw new HapticError(`"${g}" is not a digit`);
    return d;
  });
}

/**
 * Read a list of glyphs back into a message. Throws HapticError when the
 * glyphs do not form a valid frame, so a garbled pattern is never silently
 * turned into a wrong meaning.
 */
export function fromGlyphs(glyphs: Glyph[], codebook: CodebookId = 'bar5'): Message {
  if (glyphs.length < 3) throw new HapticError('A frame needs at least three glyphs');
  const [sync, cls, ...rest] = glyphs as [Glyph, Glyph, ...Glyph[]];
  const urgency = lookup(SYNC, sync);
  if (!urgency) throw new HapticError(`"${sync}" is not a start signal`);
  const type: MessageType | null = lookup(CLASS, cls);
  if (!type) throw new HapticError(`"${cls}" is not a message class`);

  switch (type) {
    case 'battery': {
      const d = digitsOf(rest, codebook);
      if (d.length === 1) return { type, value: d[0]! * 10, urgency, detail: 'coarse' };
      if (d.length === 2) return { type, value: d[0]! * 10 + d[1]!, urgency, detail: 'exact' };
      if (d.length === 3 && d.join('') === '100') return { type, value: 100, urgency, detail: 'exact' };
      throw new HapticError('Battery needs one or two digits, or 1-0-0');
    }
    case 'time': {
      if (rest.length < 2 || rest.length > 3) throw new HapticError('Time needs an hour and one or two minute digits');
      const hour = glyphHour(rest[0]!, codebook);
      if (hour === null) throw new HapticError(`"${rest[0]}" is not an hour`);
      const d = digitsOf(rest.slice(1), codebook);
      if (d[0]! > 5) throw new HapticError('Minute tens must be 0 to 5');
      if (d.length === 1) return { type, hour, minute: d[0]! * 10, urgency, detail: 'coarse' };
      return { type, hour, minute: d[0]! * 10 + d[1]!, urgency, detail: 'exact' };
    }
    case 'number': {
      const d = digitsOf(rest, codebook);
      if (d.length > 3) throw new HapticError('Number has at most three digits');
      if (d.length > 1 && d[0] === 0) throw new HapticError('Number must not start with zero');
      return { type, value: Number(d.join('')), urgency };
    }
    case 'nav': {
      const direction = lookup(DIRECTION, rest[0]!);
      if (!direction) throw new HapticError(`"${rest[0]}" is not a direction`);
      if (direction === 'arrive') {
        if (rest.length !== 1) throw new HapticError('"arrive" takes no distance');
        return { type, direction, urgency };
      }
      if (rest.length !== 2) throw new HapticError('Direction needs a distance');
      const distance = lookup(DISTANCE, rest[1]!);
      if (!distance) throw new HapticError(`"${rest[1]}" is not a distance`);
      return { type, direction, distance, urgency };
    }
  }
}

export function fromFrame(frame: Frame, codebook: CodebookId = 'bar5'): Message {
  return fromGlyphs(frame.slots.map((s) => s.glyph), codebook);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Plain-language reading of a message, for the screen and for screen readers. */
export function describe(input: unknown): string {
  const m = canonical(input);
  const tail = m.urgency && m.urgency !== 'low' ? ` (${m.urgency} urgency)` : '';
  switch (m.type) {
    case 'battery':
      return (m.detail === 'coarse' ? `Battery about ${m.value} percent` : `Battery ${m.value} percent`) + tail;
    case 'time':
      return (m.detail === 'coarse' ? `About ${m.hour}:${pad2(m.minute)}` : `${m.hour}:${pad2(m.minute)}`) + tail;
    case 'number':
      return `Number ${m.value}` + tail;
    case 'nav': {
      if (m.direction === 'arrive') return 'You have arrived' + tail;
      const where = m.direction === 'straight' ? 'Go straight' : m.direction === 'back' ? 'Turn back' : `Turn ${m.direction}`;
      return `${where}, ${m.distance}` + tail;
    }
  }
}
