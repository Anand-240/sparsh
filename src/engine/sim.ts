// A simulated table: what the receiving phone's accelerometer might see while
// another phone on the same surface plays an on/off pattern.
//
// THIS IS A MODEL, NOT A MEASUREMENT. It is used by the tests and by the
// in-app "simulated table" demo, and nothing it produces says how a real pair
// of phones on a real table behaves. What it models:
//
//   - gravity on z, plus optional slow tilt of the phone
//   - Gaussian sensor noise on every axis
//   - an eccentric-mass motor (ERM): a force that rotates at motorHz, so two
//     axes see it a quarter turn apart and the third sees a weaker copy; or,
//     with `linear`, a linear motor (LRA) whose force stays on one line, so
//     all axes move in step
//   - motor inertia: the strength rises and falls exponentially (riseMs, fallMs)
//   - sampling at `rate` with no anti-alias filter, so the tone aliases
//   - optional jitter on the sample times
//
// What it leaves out, on purpose and in the open: the motor speed is constant
// (a real ERM also changes pitch while it spins up), the table has no
// resonance and no echo, the sensor has no low-pass filter and no
// quantisation, and the coupling between the two phones is one fixed number.
// The default amplitude and noise are plausible guesses, not measured values.

import type { RawSegment } from './decode';
import type { AccelSample } from './sense';
import { mulberry32 } from './study';

export interface SimOptions {
  /** Sample rate in Hz. */
  rate?: number;
  /** Motor rotation frequency in Hz. */
  motorHz?: number;
  /** Peak acceleration the motor causes at the receiver, in m/s^2. */
  amplitude?: number;
  /** Standard deviation of the sensor noise per axis, in m/s^2. */
  noise?: number;
  /** Time constant of the motor spin-up, in ms. */
  riseMs?: number;
  /** Time constant of the motor spin-down, in ms. */
  fallMs?: number;
  /** Silence before and after the pattern, in ms. */
  leadMs?: number;
  tailMs?: number;
  /** Each sample time is moved by up to this much either way, in ms. */
  jitterMs?: number;
  seed?: number;
  /** Add a slow tilt of the phone (a wobbling table, a hand resting on it). */
  tilt?: boolean;
  /**
   * Model a linear motor (LRA) instead of a rotating one: the force goes back
   * and forth along one line, so all three axes move in step. This is the
   * harder case for the receiver, because nothing fills in while the aliased
   * tone passes through zero.
   */
  linear?: boolean;
}

const GRAVITY = 9.81;
/** How strongly each axis feels the motor, relative to `amplitude`. */
const AXIS_GAIN = { x: 1, y: 0.7, z: 0.4 };
/** Phase of the z axis relative to x, in radians. */
const Z_PHASE = 0.7;

export function simulateAccel(segments: RawSegment[], options: SimOptions = {}): AccelSample[] {
  const rate = Math.max(1, options.rate ?? 200);
  const motorHz = options.motorHz ?? 175;
  const amplitude = options.amplitude ?? 0.3;
  const noise = options.noise ?? 0.02;
  const riseMs = Math.max(0.001, options.riseMs ?? 35);
  const fallMs = Math.max(0.001, options.fallMs ?? 60);
  const leadMs = Math.max(0, options.leadMs ?? 500);
  const tailMs = Math.max(0, options.tailMs ?? 500);
  const jitterMs = Math.max(0, options.jitterMs ?? 0);
  const linear = options.linear ?? false;
  const random = mulberry32(options.seed ?? 1);

  // Box-Muller: two uniform numbers in, one normal number out.
  const normal = () => {
    const u = Math.max(1e-12, random());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
  };

  // The drive signal as a list of steps: silence, the pattern, silence.
  const steps: RawSegment[] = [
    { on: false, ms: leadMs },
    ...segments.filter((s) => s.ms > 0).map((s) => ({ on: s.on, ms: s.ms })),
    { on: false, ms: tailMs },
  ];
  const total = steps.reduce((sum, s) => sum + s.ms, 0);
  const phase0 = random() * 2 * Math.PI;

  const out: AccelSample[] = [];
  const dt = 1000 / rate;
  let step = 0;
  let stepStart = 0;
  let levelAtStepStart = 0; // motor strength, 0 to 1, when the current step began
  let lastT = -Infinity;

  /** Motor strength a given time into the current step. */
  const levelAfter = (ms: number): number => {
    const s = steps[step]!;
    return s.on
      ? 1 - (1 - levelAtStepStart) * Math.exp(-ms / riseMs)
      : levelAtStepStart * Math.exp(-ms / fallMs);
  };

  const count = Math.floor(total / dt) + 1;
  for (let i = 0; i < count; i++) {
    let t = i * dt + (jitterMs > 0 ? (random() * 2 - 1) * jitterMs : 0);
    // A sensor never reports time running backwards.
    t = Math.max(t, lastT + 0.01, 0);
    lastT = t;

    while (step < steps.length - 1 && t >= stepStart + steps[step]!.ms) {
      levelAtStepStart = levelAfter(steps[step]!.ms);
      stepStart += steps[step]!.ms;
      step++;
    }
    const level = levelAfter(t - stepStart);

    // The value is taken at the jittered time, as a real sensor would.
    const angle = phase0 + (2 * Math.PI * motorHz * t) / 1000;
    const a = amplitude * level;
    // Tilt: gravity leans a few degrees into x and y, slowly.
    const lean = options.tilt ? 0.05 * Math.sin((2 * Math.PI * 0.15 * t) / 1000) + 0.00001 * t : 0;
    const roll = options.tilt ? 0.03 * Math.sin((2 * Math.PI * 0.4 * t) / 1000 + 1) : 0;

    out.push({
      t,
      x: GRAVITY * Math.sin(lean) + a * AXIS_GAIN.x * Math.cos(angle) + noise * normal(),
      y: GRAVITY * Math.sin(roll) + a * AXIS_GAIN.y * (linear ? Math.cos(angle) : Math.sin(angle)) + noise * normal(),
      z:
        GRAVITY * Math.cos(lean) * Math.cos(roll) +
        a * AXIS_GAIN.z * Math.cos(linear ? angle : angle + Z_PHASE) +
        noise * normal(),
    });
  }
  return out;
}
