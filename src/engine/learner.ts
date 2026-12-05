// Personalisation: the language adapts to one person and to where they are.
//
// Learning profile: the engine watches which mistakes a user makes and changes
// the rendering, not the meaning. Too many wrong answers slow the tempo. Mixing
// up pulse COUNTS (3 vs 4) turns on pair chunking. Mixing up pulse LENGTHS
// (short vs long) stretches the long pulse. A clean streak speeds things up.
//
// Environment: when the phone is in a pocket or the user is moving, pulses get
// longer, strength goes to maximum and the frame is played twice.

import { UNIT_MAX, makeTiming } from './compile';
import type { Detail, DeviceProfile, Glyph, TimingProfile } from './types';

export type Environment = 'still' | 'moving';

export interface Outcome {
  correct: boolean;
  countErrors: number;
  lengthErrors: number;
}

export interface LearnerProfile {
  /** Preferred short-pulse length in ms, before environment scaling. */
  unit: number;
  longRatio: number;
  group: boolean;
  detail: Detail;
  environment: Environment;
  /** When true, the environment is detected from the accelerometer instead of set by hand. */
  autoEnvironment: boolean;
  /** Personal border between a short and a long tap, in ms. */
  tapLongFromMs: number;
  /** When false, the profile only changes by hand. */
  autoAdapt: boolean;
  /** Most recent outcomes, newest last. */
  recent: Outcome[];
  /** Outcomes since the tempo last changed. */
  sinceTempoChange: number;
  /** Human-readable history of what was adapted and why, newest last. */
  log: string[];
}

export const TEMPO_WINDOW = 8;
export const ERROR_WINDOW = 16;
const RECENT_MAX = 40;
const LOG_MAX = 12;
const FASTEST_UNIT = 120;
/** Stretching the long pulse further only makes patterns slower, not clearer. */
export const LONG_RATIO_MAX = 3.5;

export function defaultProfile(): LearnerProfile {
  return {
    unit: 160,
    longRatio: 3,
    group: false,
    detail: 'exact',
    environment: 'still',
    autoEnvironment: false,
    tapLongFromMs: 280,
    autoAdapt: true,
    recent: [],
    sinceTempoChange: 0,
    log: [],
  };
}

function count(glyph: Glyph, pulse: 'S' | 'L'): number {
  return glyph.split('').filter((p) => p === pulse).length;
}

/**
 * Compare what was played with what the user answered, glyph by glyph, and
 * sort each miss into "counted the pulses wrong" or "took short for long".
 */
export function compareGlyphs(expected: Glyph[], answered: Glyph[]): Outcome {
  let countErrors = 0;
  let lengthErrors = 0;
  const n = Math.max(expected.length, answered.length);
  for (let i = 0; i < n; i++) {
    const e = expected[i];
    const a = answered[i];
    if (e === a) continue;
    if (e === undefined || a === undefined) continue;
    if (count(e, 'L') === count(a, 'L')) countErrors++;
    else lengthErrors++;
  }
  const correct = expected.length === answered.length && expected.every((g, i) => g === answered[i]);
  return { correct, countErrors, lengthErrors };
}

function push<T>(list: T[], item: T, max: number): T[] {
  return [...list, item].slice(-max);
}

/**
 * Record one answer and adapt the profile. Returns the new profile and the
 * list of changes made on this step (empty most of the time).
 */
export function recordOutcome(
  profile: LearnerProfile,
  outcome: Outcome,
  device: DeviceProfile,
): { profile: LearnerProfile; changes: string[] } {
  let next: LearnerProfile = {
    ...profile,
    recent: push(profile.recent, outcome, RECENT_MAX),
    sinceTempoChange: profile.sinceTempoChange + 1,
  };
  const changes: string[] = [];
  if (!profile.autoAdapt) return { profile: next, changes };

  // Tempo: judged on the answers given since the tempo last changed.
  if (next.sinceTempoChange >= TEMPO_WINDOW) {
    const window = next.recent.slice(-TEMPO_WINDOW);
    const right = window.filter((o) => o.correct).length;
    const floor = Math.max(FASTEST_UNIT, device.minPulseMs);
    if (right <= TEMPO_WINDOW / 2 && next.unit < UNIT_MAX) {
      const unit = Math.min(UNIT_MAX, next.unit + 20);
      changes.push(`Slowed down to ${unit} ms pulses: only ${right} of the last ${TEMPO_WINDOW} were right.`);
      next = { ...next, unit, sinceTempoChange: 0 };
    } else if (right === TEMPO_WINDOW && next.unit > floor) {
      const unit = Math.max(floor, next.unit - 10);
      changes.push(`Sped up to ${unit} ms pulses: the last ${TEMPO_WINDOW} were all right.`);
      next = { ...next, unit, sinceTempoChange: 0 };
    }
  }

  // Rendering: judged on the kind of mistakes in the recent answers.
  const errors = next.recent.slice(-ERROR_WINDOW);
  const countErrors = errors.reduce((sum, o) => sum + o.countErrors, 0);
  const lengthErrors = errors.reduce((sum, o) => sum + o.lengthErrors, 0);
  let handled = false;
  if (countErrors >= 3 && !next.group) {
    changes.push('Short pulses are now chunked in pairs: pulse counts were being mixed up.');
    next = { ...next, group: true };
    handled = true;
  }
  if (lengthErrors >= 3 && next.longRatio < LONG_RATIO_MAX) {
    const longRatio = Math.min(LONG_RATIO_MAX, next.longRatio + 0.5);
    changes.push(`Long pulses are now ${longRatio} times a short one: short and long were being mixed up.`);
    next = { ...next, longRatio };
    handled = true;
  }
  if (handled) {
    // Start counting afresh so one bad patch does not trigger the same change twice.
    next = { ...next, recent: next.recent.map((o) => ({ ...o, countErrors: 0, lengthErrors: 0 })) };
  }

  if (changes.length) {
    next = { ...next, log: changes.reduce((log, c) => push(log, c, LOG_MAX), next.log) };
  }
  return { profile: next, changes };
}

/**
 * Concrete timings for this person, in this place, on this device. makeTiming
 * clamps every value to what the motor can render, so the result always passes
 * the timing rules of the ambiguity check.
 */
export function resolveTiming(profile: LearnerProfile, device: DeviceProfile): TimingProfile {
  const moving = profile.environment === 'moving';
  return makeTiming(
    {
      unit: Math.round(profile.unit * (moving ? 1.25 : 1)),
      longRatio: Math.min(LONG_RATIO_MAX, profile.longRatio),
      group: profile.group,
      repeat: moving ? 2 : 1,
    },
    device,
  );
}

/** Accuracy over the recent answers, or null when there are none yet. */
export function recentAccuracy(profile: LearnerProfile): number | null {
  if (profile.recent.length === 0) return null;
  return profile.recent.filter((o) => o.correct).length / profile.recent.length;
}
