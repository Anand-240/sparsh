// Environment detection: is the phone lying still, held, or moving with a
// walking person? Read from the accelerometer alone. "Moving" switches the
// language to longer, stronger, repeated pulses (see learner.ts).
//
// Feature: standard deviation of the acceleration magnitude over a window.
// Gravity is constant in magnitude, so it drops out. Walking swings the
// magnitude by about 1-3 m/s^2; a phone on a table moves it by a few
// hundredths. The border has hysteresis so the mode does not flicker.

import type { AccelSample } from './sense';
import type { Environment } from './learner';

export const MOTION = {
  /** Window length used for one decision, ms. */
  WINDOW_MS: 2000,
  /** Fewer samples than this in a window: no decision. */
  MIN_SAMPLES: 20,
  /** Become "moving" above this spread, m/s^2. */
  MOVING_ABOVE: 0.9,
  /** Become "still" again below this spread, m/s^2. */
  STILL_BELOW: 0.45,
  /** Ignore the sensor this long after the app's own motor stops, ms: the
   *  phone's own vibration would otherwise read as walking. */
  SETTLE_MS: 500,
} as const;

export interface MotionReading {
  /** Spread of the acceleration magnitude, m/s^2. Null when too few samples. */
  spread: number | null;
  environment: Environment;
}

export function magnitudeSpread(samples: AccelSample[]): number | null {
  if (samples.length < MOTION.MIN_SAMPLES) return null;
  let sum = 0;
  let sq = 0;
  for (const s of samples) {
    const m = Math.hypot(s.x, s.y, s.z);
    sum += m;
    sq += m * m;
  }
  const mean = sum / samples.length;
  return Math.sqrt(Math.max(0, sq / samples.length - mean * mean));
}

/** Decide the environment for the newest window, given the previous decision. */
export function classifyMotion(samples: AccelSample[], previous: Environment): MotionReading {
  const spread = magnitudeSpread(samples);
  if (spread === null) return { spread, environment: previous };
  if (previous === 'moving') return { spread, environment: spread < MOTION.STILL_BELOW ? 'still' : 'moving' };
  return { spread, environment: spread > MOTION.MOVING_ABOVE ? 'moving' : 'still' };
}

/** Keeps the last WINDOW_MS of samples and classifies them as they stream in. */
export class MotionWatcher {
  private window: AccelSample[] = [];
  private current: Environment;

  constructor(initial: Environment = 'still') {
    this.current = initial;
  }

  push(samples: AccelSample[]): MotionReading {
    for (const s of samples) this.window.push(s);
    const newest = this.window[this.window.length - 1];
    if (newest) {
      const from = newest.t - MOTION.WINDOW_MS;
      let i = 0;
      while (i < this.window.length && this.window[i]!.t < from) i++;
      if (i > 0) this.window.splice(0, i);
    }
    // Only decide once a full window has been seen.
    const first = this.window[0];
    const full = first && newest && newest.t - first.t >= MOTION.WINDOW_MS * 0.9;
    if (!full) return { spread: null, environment: this.current };
    const reading = classifyMotion(this.window, this.current);
    this.current = reading.environment;
    return reading;
  }

  /** Forget the window (the motor was running). The decision is kept until a
   *  new full window has been seen. */
  reset(): void {
    this.window = [];
  }

  get environment(): Environment {
    return this.current;
  }
}

/** A synthetic walk (about 1.8 steps per second) for tests and the simulator. */
export function simulatedWalking(ms: number, rate = 60, stepHz = 1.8, swing = 2.2, seed = 1): AccelSample[] {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5);
  const out: AccelSample[] = [];
  const n = Math.round((ms / 1000) * rate);
  for (let i = 0; i < n; i++) {
    const t = (i * 1000) / rate;
    const phase = 2 * Math.PI * stepHz * (t / 1000);
    out.push({ t, x: 0.6 * Math.sin(phase / 2) + 0.1 * rnd(), y: 9.81 + swing * Math.sin(phase) + 0.2 * rnd(), z: 0.4 * Math.cos(phase) + 0.1 * rnd() });
  }
  return out;
}

/** A phone lying on a table: gravity plus sensor noise. */
export function simulatedStill(ms: number, rate = 60, noise = 0.03, seed = 2): AccelSample[] {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5);
  const out: AccelSample[] = [];
  const n = Math.round((ms / 1000) * rate);
  for (let i = 0; i < n; i++) {
    out.push({ t: (i * 1000) / rate, x: noise * rnd(), y: noise * rnd(), z: 9.81 + noise * rnd() });
  }
  return out;
}
