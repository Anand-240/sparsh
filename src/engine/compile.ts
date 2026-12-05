// Frame -> pattern. This is where the language meets a real motor.
//
// The pattern is designed on/off first, because most budget Android phones
// cannot change vibration strength: there, every non-zero amplitude plays at
// full power. Strength is only ever a redundant extra cue, never the carrier
// of meaning.

import { toFrame } from './frame';
import type {
  CodebookId,
  DeviceProfile,
  Frame,
  Glyph,
  Pattern,
  Segment,
  TimingProfile,
} from './types';
import { HapticError } from './types';

/** A safe assumption for an unknown phone: a slow motor with fixed strength. */
export const DEFAULT_DEVICE: DeviceProfile = {
  hasVibrator: true,
  hasAmplitudeControl: false,
  minPulseMs: 120,
  minGapMs: 150,
  source: 'manual',
  label: 'Assumed budget phone (on/off motor)',
};

export const NO_VIBRATOR: DeviceProfile = {
  hasVibrator: false,
  hasAmplitudeControl: false,
  minPulseMs: 120,
  minGapMs: 150,
  source: 'none',
  label: 'No vibration here: pattern is shown on screen',
};

export interface TimingRequest {
  /** Wanted short-pulse length in ms. */
  unit?: number;
  longRatio?: number;
  group?: boolean;
  repeat?: number;
}

export const UNIT_MIN = 80;
export const UNIT_MAX = 260;

/**
 * Turn a wanted tempo into concrete timings this device can render.
 * Pulses and gaps are never allowed below what the motor can produce.
 */
export function makeTiming(request: TimingRequest = {}, device: DeviceProfile = DEFAULT_DEVICE): TimingProfile {
  const wanted = Math.min(UNIT_MAX, Math.max(UNIT_MIN, Math.round(request.unit ?? 150)));
  const unit = Math.max(wanted, device.minPulseMs);
  const longRatio = Math.min(4, Math.max(2, request.longRatio ?? 3));
  const intraGap = Math.max(device.minGapMs, unit);
  const fieldGap = Math.max(500, 4 * unit, Math.round(3.2 * intraGap));
  return {
    unit,
    longRatio,
    intraGap,
    fieldGap,
    group: request.group ?? false,
    groupGap: Math.round(1.8 * intraGap),
    repeat: Math.min(3, Math.max(1, Math.round(request.repeat ?? 1))),
    repeatGap: 2 * fieldGap,
  };
}

const STRONG = 255;
const SOFT = 170;

/** On/off segments for one glyph. */
export function glyphSegments(
  glyph: Glyph,
  timing: TimingProfile,
  slot: number,
  amplitudeFor: (pulse: 'S' | 'L') => number,
): Segment[] {
  const out: Segment[] = [];
  const pulses = glyph.split('');
  let shortRun = 0; // position inside the current run of short pulses
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    if (p !== 'S' && p !== 'L') throw new HapticError(`Bad pulse "${p}" in glyph "${glyph}"`);
    const ms = p === 'L' ? Math.round(timing.unit * timing.longRatio) : timing.unit;
    out.push({ on: true, ms, amplitude: amplitudeFor(p), slot, pulse: p });
    shortRun = p === 'S' ? shortRun + 1 : 0;
    if (i === pulses.length - 1) break;

    let gap = timing.intraGap;
    if (timing.group && p === 'S' && pulses[i + 1] === 'S' && shortRun % 2 === 0) {
      // Chunk shorts in pairs: four shorts are felt as "two, two", three as "two, one".
      gap = timing.groupGap;
    }
    out.push({ on: false, ms: gap, amplitude: 0, slot });
  }
  return out;
}

export interface CompileOptions {
  codebook?: CodebookId;
  timing?: TimingProfile;
  device?: DeviceProfile;
  /** Play every pulse at full strength (used when the phone is in a pocket). */
  fullStrength?: boolean;
}

/** Compile a frame for a device. */
export function compileFrame(frame: Frame, options: CompileOptions = {}): Pattern {
  const device = options.device ?? DEFAULT_DEVICE;
  const timing = options.timing ?? makeTiming({}, device);
  const notes: string[] = [];

  if (!device.hasVibrator) {
    notes.push('No vibrator on this device: the pattern is shown on screen only.');
  } else if (!device.hasAmplitudeControl) {
    notes.push('No amplitude control: strength is fixed, so meaning is carried by rhythm alone.');
  } else if (!options.fullStrength) {
    notes.push('Amplitude control found: short pulses play softer as a redundant cue.');
  }
  if (timing.group) notes.push('Short pulses are chunked in pairs to make counting easier.');
  if (timing.repeat > 1) notes.push(`The frame is played ${timing.repeat} times.`);

  const soft = device.hasAmplitudeControl && !options.fullStrength ? SOFT : STRONG;
  const one: Segment[] = [];
  frame.slots.forEach((slot, index) => {
    if (index > 0) one.push({ on: false, ms: timing.fieldGap, amplitude: 0, slot: -1 });
    // The start signal is always at full strength so it cuts through.
    const amp = (p: 'S' | 'L') => (slot.name === 'sync' || p === 'L' ? STRONG : soft);
    one.push(...glyphSegments(slot.glyph, timing, index, amp));
  });

  const segments: Segment[] = [];
  for (let r = 0; r < timing.repeat; r++) {
    if (r > 0) segments.push({ on: false, ms: timing.repeatGap, amplitude: 0, slot: -1 });
    segments.push(...one.map((s) => ({ ...s })));
  }
  const durationMs = segments.reduce((sum, s) => sum + s.ms, 0);
  return { frame, timing, segments, durationMs, notes };
}

/** Compile a JSON message for a device. Throws HapticError when the message is invalid. */
export function compile(message: unknown, options: CompileOptions = {}): Pattern {
  return compileFrame(toFrame(message, options.codebook ?? 'bar5'), options);
}

/** Arrays for Android's VibrationEffect.createWaveform(timings, amplitudes, -1). */
export function toWaveform(pattern: Pattern): { timings: number[]; amplitudes: number[] } {
  return {
    timings: pattern.segments.map((s) => s.ms),
    amplitudes: pattern.segments.map((s) => (s.on ? s.amplitude : 0)),
  };
}

/** Array for the web Vibration API: on, off, on, off... starting with "on". */
export function toWebVibrate(pattern: Pattern): number[] {
  return pattern.segments.map((s) => s.ms);
}
