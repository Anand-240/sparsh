// Core types of the Sparsh haptic language.
//
// A message is plain JSON. The engine turns it into a FRAME (a list of named
// slots, each holding a glyph), and a frame into a PATTERN (on/off timings a
// vibration motor can play). Every step is reversible, which is what lets the
// decoder and the tests prove that no two messages collide.

/** One vibration pulse: S = short, L = long. The whole language is on/off only. */
export type Pulse = 'S' | 'L';

/** A glyph is a short run of pulses, written as a string such as "LSS". */
export type Glyph = string;

export type Urgency = 'low' | 'normal' | 'high';
export type Direction = 'left' | 'right' | 'straight' | 'back' | 'arrive';
export type Distance = 'near' | 'mid' | 'far';
export type ReplyValue = 'repeat' | 'ack' | 'later' | 'escalate';

/** exact = every digit; coarse = tens only (battery) or ten-minute steps (time). */
export type Detail = 'exact' | 'coarse';

export interface BatteryMessage {
  type: 'battery';
  /** Percent, 0 to 100. */
  value: number;
  urgency?: Urgency;
  detail?: Detail;
}

export interface TimeMessage {
  type: 'time';
  /** 0 to 23 on input. The pattern carries a 12-hour clock, so decoding returns 1 to 12. */
  hour: number;
  /** 0 to 59. */
  minute: number;
  urgency?: Urgency;
  detail?: Detail;
}

export interface NumberMessage {
  type: 'number';
  /** 0 to 999. */
  value: number;
  urgency?: Urgency;
}

export interface NavMessage {
  type: 'nav';
  direction: Direction;
  /** Not used when direction is "arrive". */
  distance?: Distance;
  urgency?: Urgency;
}

export type Message = BatteryMessage | TimeMessage | NumberMessage | NavMessage;
export type MessageType = Message['type'];

/** What a user taps back on the screen. */
export interface ReplyMessage {
  type: 'reply';
  value: ReplyValue;
}

export type SlotName =
  | 'sync'
  | 'class'
  | 'digit'
  | 'hour'
  | 'direction'
  | 'distance';

export interface Slot {
  name: SlotName;
  glyph: Glyph;
  /** Plain-language meaning of this slot, for the on-screen ribbon and screen readers. */
  label: string;
}

export interface Frame {
  slots: Slot[];
}

/** Which digit code a pattern uses. "count" is the naive baseline used in the study. */
export type CodebookId = 'bar5' | 'count';

export interface TimingProfile {
  /** Length of a short pulse, in ms. */
  unit: number;
  /** A long pulse is unit * longRatio. */
  longRatio: number;
  /** Silence between two pulses of the same glyph, in ms. */
  intraGap: number;
  /** Silence between two glyphs, in ms. */
  fieldGap: number;
  /** When true, runs of short pulses are chunked in pairs with a slightly wider gap. */
  group: boolean;
  /** Silence between pairs when grouping is on, in ms. */
  groupGap: number;
  /** How many times the whole frame is played. */
  repeat: number;
  /** Silence between repeats, in ms. */
  repeatGap: number;
}

export interface DeviceProfile {
  hasVibrator: boolean;
  /** False on most budget phones: every pulse then plays at full strength. */
  hasAmplitudeControl: boolean;
  /** Shortest pulse the motor renders reliably, in ms. */
  minPulseMs: number;
  /** Shortest silence that is still felt as a gap, in ms. */
  minGapMs: number;
  /** Where the profile came from, shown in the UI. */
  source: 'android' | 'web' | 'none' | 'manual';
  label: string;
}

/** One stretch of the pattern: motor on or motor off. */
export interface Segment {
  on: boolean;
  ms: number;
  /** 0 to 255. Always 0 when off. */
  amplitude: number;
  /** Index of the slot this segment belongs to, or -1 for gaps between slots. */
  slot: number;
  pulse?: Pulse;
}

export interface Pattern {
  frame: Frame;
  timing: TimingProfile;
  segments: Segment[];
  durationMs: number;
  /** Notes about adaptations the compiler made for this device. */
  notes: string[];
}

export class HapticError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HapticError';
  }
}
