import { describe, expect, it } from 'vitest';
import {
  Receiver,
  canonical,
  chooseSymbolMs,
  compile,
  decodeSamples,
  makeTiming,
  mulberry32,
  probeBits,
  probeSegments,
  probeWaveform,
  readProbe,
  samplesFromCsv,
  samplesToCsv,
  sense,
  simulateAccel,
} from '../../src/engine';
import type { AccelSample, Message, RawSegment, ReceiverEvent } from '../../src/engine';

// Everything in this file runs against the simulated table in sim.ts. The
// numbers are limits of the decoder on that model. They are not measurements
// of real phones on a real table.

type Input = Record<string, unknown>;
type SimOptions = NonNullable<Parameters<typeof simulateAccel>[1]>;

/** A spread of real messages: every class, every urgency, short and long frames. */
const MESSAGES: Input[] = [
  { type: 'battery', value: 73 },
  { type: 'battery', value: 100, urgency: 'high' },
  { type: 'battery', value: 40, detail: 'coarse', urgency: 'normal' },
  { type: 'battery', value: 9 },
  { type: 'time', hour: 14, minute: 35 },
  { type: 'time', hour: 23, minute: 49, urgency: 'high' },
  { type: 'time', hour: 0, minute: 5, detail: 'coarse', urgency: 'normal' },
  { type: 'number', value: 7, urgency: 'normal' },
  { type: 'number', value: 908 },
  { type: 'number', value: 444, urgency: 'high' },
  { type: 'nav', direction: 'left', distance: 'near', urgency: 'high' },
  { type: 'nav', direction: 'back', distance: 'far', urgency: 'normal' },
  { type: 'nav', direction: 'arrive' },
];

const UNITS = [150, 240]; // default tempo and slow tempo
const REPEATS = [1, 2];

interface Tally {
  total: number;
  /** Decoded to exactly the message that was sent, with the right repeat count. */
  ok: number;
  /** Decoded to a different message: the dangerous outcome. */
  wrong: number;
  /** Wrong although the frame was played twice: the repeat check did not catch it. */
  wrongRepeated: number;
  /** Rejected because no vibration stood out of the noise. */
  noSignal: number;
  /** Vibration found but the frame was rejected as damaged. */
  unreadable: number;
}

/** Send every message at both tempos and repeat counts through the simulated table. */
function runTable(sim: SimOptions, seed: number = 1, units: number[] = UNITS): Tally {
  const tally: Tally = { total: 0, ok: 0, wrong: 0, wrongRepeated: 0, noSignal: 0, unreadable: 0 };
  for (const unit of units) {
    for (const repeat of REPEATS) {
      MESSAGES.forEach((message, index) => {
        const pattern = compile(message, { timing: makeTiming({ unit, repeat }) });
        const samples = simulateAccel(pattern.segments, { ...sim, seed: seed * 1000 + index * 10 + unit + repeat });
        const decoded = decodeSamples(samples);
        tally.total++;
        if (!decoded.result) {
          if (decoded.sense.hasSignal) tally.unreadable++;
          else tally.noSignal++;
        } else if (
          JSON.stringify(decoded.result.message) === JSON.stringify(canonical(message)) &&
          decoded.result.repeats === repeat
        ) {
          tally.ok++;
        } else {
          tally.wrong++;
          if (repeat > 1) tally.wrongRepeated++;
        }
      });
    }
  }
  return tally;
}

function show(label: string, t: Tally): string {
  return `${label}: ${t.ok}/${t.total} ok, ${t.wrong} wrong, ${t.unreadable} unreadable, ${t.noSignal} no signal`;
}

/** Feed samples to a receiver in batches of batchMs, as a sensor callback would. */
function stream(receiver: Receiver, samples: AccelSample[], batchMs: number = 100) {
  const events: { at: number; event: ReceiverEvent }[] = [];
  let maxSize = 0;
  let batch: AccelSample[] = [];
  let batchEnd = (samples[0]?.t ?? 0) + batchMs;
  const flush = () => {
    if (batch.length === 0) return;
    const at = batch[batch.length - 1]!.t;
    for (const event of receiver.push(batch)) events.push({ at, event });
    maxSize = Math.max(maxSize, receiver.size);
    batch = [];
  };
  for (const s of samples) {
    if (s.t >= batchEnd) {
      flush();
      batchEnd += batchMs;
    }
    batch.push(s);
  }
  flush();
  return { events, maxSize };
}

const quiet = (ms: number, options: SimOptions = {}) => simulateAccel([], { leadMs: ms, tailMs: 0, ...options });

describe('sense', () => {
  it('returns an empty, well-formed result for no or too few samples', () => {
    for (const input of [[], [{ t: 0, x: 0, y: 0, z: 9.81 }]] as AccelSample[][]) {
      const s = sense(input);
      expect(s.hasSignal).toBe(false);
      expect(s.segments).toEqual([]);
      expect(s.startT).toBeNaN();
      expect(s.endT).toBeNaN();
      expect(s.envelope).toEqual([]);
      expect(decodeSamples(input).result).toBeNull();
      expect(decodeSamples(input).error).toMatch(/No vibration/);
    }
  });

  it('measures the sample rate from the timestamps', () => {
    const pattern = compile({ type: 'battery', value: 73 });
    expect(sense(simulateAccel(pattern.segments)).sampleRate).toBeCloseTo(200, 0);
    expect(sense(simulateAccel(pattern.segments, { rate: 60 })).sampleRate).toBeCloseTo(60, 0);
    expect(sense(simulateAccel(pattern.segments, { rate: 200, jitterMs: 1 })).sampleRate).toBeGreaterThan(180);
  });

  it('finds the pattern: on first and last, right count, right place in time', () => {
    const pattern = compile({ type: 'battery', value: 73 });
    const s = sense(simulateAccel(pattern.segments, { leadMs: 700, tailMs: 900 }));
    expect(s.hasSignal).toBe(true);
    expect(s.segments.length).toBe(pattern.segments.length);
    s.segments.forEach((seg, i) => expect(seg.on, `segment ${i}`).toBe(i % 2 === 0));
    expect(Math.abs(s.startT - 700)).toBeLessThan(40);
    expect(Math.abs(s.endT - (700 + pattern.durationMs))).toBeLessThan(40);
    expect(s.snr).toBeGreaterThan(4);
    expect(s.peak).toBeGreaterThan(s.threshold);
    expect(s.threshold).toBeGreaterThan(s.floor);
  });

  it('keeps the envelope small enough to draw', () => {
    const pattern = compile({ type: 'time', hour: 11, minute: 49 }, { timing: makeTiming({ repeat: 2 }) });
    const samples = simulateAccel(pattern.segments);
    expect(samples.length).toBeGreaterThan(2000);
    const { envelope } = sense(samples);
    expect(envelope.length).toBeLessThanOrEqual(400);
    expect(envelope.length).toBeGreaterThan(300);
    for (let i = 1; i < envelope.length; i++) expect(envelope[i]!.t).toBeGreaterThan(envelope[i - 1]!.t);
  });

  it('undoes the duration bias of its own smoothing window', () => {
    // An ideal motor (no spin-up, no spin-down) isolates what the pipeline
    // itself adds. Uncorrected, the 40 ms RMS window would stretch every "on"
    // by roughly 25 ms. After correction the error stays inside a few ms.
    const errors: number[] = [];
    MESSAGES.forEach((message, index) => {
      const pattern = compile(message);
      const s = sense(simulateAccel(pattern.segments, { riseMs: 0.01, fallMs: 0.01, seed: index + 1 }));
      expect(s.segments.length).toBe(pattern.segments.length);
      pattern.segments.forEach((seg, i) => {
        if (seg.on) errors.push(s.segments[i]!.ms - seg.ms);
      });
    });
    const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
    expect(Math.abs(mean)).toBeLessThan(5);
    expect(Math.max(...errors.map(Math.abs))).toBeLessThan(15);
  });

  it('reads a real (slow) motor with at most a small leftover bias', () => {
    // With the default motor model (35 ms spin-up, 60 ms spin-down) the "on"
    // runs still come out within about 15 ms of what was sent, at 200 Hz.
    const errors: number[] = [];
    MESSAGES.forEach((message, index) => {
      const pattern = compile(message);
      const s = sense(simulateAccel(pattern.segments, { seed: index + 1 }));
      expect(s.segments.length).toBe(pattern.segments.length);
      pattern.segments.forEach((seg, i) => {
        if (seg.on) errors.push(s.segments[i]!.ms - seg.ms);
      });
    });
    expect(Math.max(...errors.map(Math.abs))).toBeLessThan(25);
  });

  it('copes with dropped samples, unsorted input and broken values', () => {
    const message = { type: 'time', hour: 9, minute: 27, urgency: 'normal' };
    const pattern = compile(message);
    const clean = simulateAccel(pattern.segments, { seed: 5 });
    const random = mulberry32(99);

    // One sample in five lost: the rate is uneven, the windows are in time, so it still reads.
    const holes = clean.filter(() => random() > 0.2);
    expect(decodeSamples(holes).result?.message).toEqual(canonical(message));

    const shuffled = [...clean];
    for (let i = 0; i + 1 < shuffled.length; i += 7) {
      [shuffled[i], shuffled[i + 1]] = [shuffled[i + 1]!, shuffled[i]!];
    }
    expect(decodeSamples(shuffled).result?.message).toEqual(canonical(message));

    const broken = [...clean];
    broken.splice(100, 0, { t: NaN, x: 0, y: 0, z: 0 }, { t: 500, x: Infinity, y: 0, z: 0 });
    expect(decodeSamples(broken).result?.message).toEqual(canonical(message));
  });

  it('reports a damaged frame as an error instead of throwing', () => {
    // Two pulses are a vibration, but not a frame.
    const two: RawSegment[] = [{ on: true, ms: 300 }, { on: false, ms: 300 }, { on: true, ms: 300 }];
    const decoded = decodeSamples(simulateAccel(two));
    expect(decoded.sense.hasSignal).toBe(true);
    expect(decoded.result).toBeNull();
    expect(decoded.error).toBeTruthy();
  });

  it('decodes the baseline counting codebook when told to', () => {
    const message: Message = { type: 'battery', value: 38, urgency: 'low', detail: 'exact' };
    const samples = simulateAccel(compile(message, { codebook: 'count' }).segments);
    expect(decodeSamples(samples, { codebook: 'count' }).result?.message).toEqual(message);
  });
});

describe('round trip through the simulated table', () => {
  it('compares decoded messages in canonical form (time comes back on a 12-hour clock)', () => {
    const pattern = compile({ type: 'time', hour: 23, minute: 49, urgency: 'high' });
    const decoded = decodeSamples(simulateAccel(pattern.segments));
    expect(decoded.error).toBeNull();
    expect(decoded.result!.message).toEqual({ type: 'time', hour: 11, minute: 49, urgency: 'high', detail: 'exact' });
  });

  it('decodes every message at 200 Hz, default and slow tempo, repeat 1 and 2', () => {
    for (const unit of UNITS) {
      for (const repeat of REPEATS) {
        MESSAGES.forEach((message, index) => {
          const pattern = compile(message, { timing: makeTiming({ unit, repeat }) });
          const decoded = decodeSamples(simulateAccel(pattern.segments, { seed: index + unit + repeat }));
          const label = `${JSON.stringify(message)} unit ${unit} x${repeat}`;
          expect(decoded.error, label).toBeNull();
          expect(decoded.result!.message, label).toEqual(canonical(message));
          expect(decoded.result!.repeats, label).toBe(repeat);
        });
      }
    }
  });

  it('decodes every message at 200 Hz with timestamp jitter and tilt', () => {
    for (const seed of [1, 2, 3]) {
      const t = runTable({ rate: 200, jitterMs: 2, tilt: true }, seed);
      expect(t, show('200 Hz jitter+tilt', t)).toMatchObject({ ok: t.total, wrong: 0 });
    }
  });

  it('decodes every message at 60 Hz with steady timestamps, with and without tilt', () => {
    // 175 Hz sampled at 60 Hz aliases to 5 Hz. That still passes the high-pass.
    for (const sim of [{ rate: 60 }, { rate: 60, tilt: true }, { rate: 60, jitterMs: 1 }] as SimOptions[]) {
      const t = runTable(sim);
      expect(t, show(JSON.stringify(sim), t)).toMatchObject({ ok: t.total, wrong: 0 });
    }
  });

  it('at 60 Hz with 2 ms timestamp jitter and tilt: most messages, and never a wrong one', () => {
    // LIMIT. At 60 Hz there are only about 12 samples in the high-pass window.
    // With jittered sample times a run of samples can land on the same phase
    // of the motor tone, look like a constant, and be removed with gravity:
    // a pulse then breaks in two or goes missing. The frame is rejected (the
    // grammar or the repeat check catches it); it is not decoded wrongly.
    let ok = 0;
    let total = 0;
    for (const seed of [1, 2, 3]) {
      const t = runTable({ rate: 60, jitterMs: 2, tilt: true }, seed);
      console.log(show(`60 Hz, jitter 2 ms, tilt, seed ${seed}`, t));
      expect(t.wrong).toBe(0);
      ok += t.ok;
      total += t.total;
    }
    expect(ok / total).toBeGreaterThan(0.8);
    expect(ok).toBeLessThan(total); // if this ever becomes perfect, tighten the bound above
  });
});

describe('limits on the simulated table', () => {
  it('decode success against sensor noise (motor amplitude fixed at 0.3 m/s^2)', () => {
    // LIMIT. At 200 Hz every message decodes up to a noise of 0.06 m/s^2 per
    // axis, nearly all at 0.075, and from 0.1 on (amplitude/noise of 3)
    // sense() says "no signal": it fails closed. 60 Hz starts to lose frames
    // at 0.04.
    const levels = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.075, 0.1, 0.15, 0.2];
    const rows = levels.map((noise) => ({
      noise,
      at200: runTable({ rate: 200, noise }),
      at60: runTable({ rate: 60, noise }),
    }));
    console.log(
      ['noise (m/s^2) | 200 Hz | 60 Hz']
        .concat(rows.map((r) => `${r.noise} | ${show('', r.at200).slice(2)} | ${show('', r.at60).slice(2)}`))
        .join('\n'),
    );
    for (const r of rows) {
      expect(r.at200.wrong, `noise ${r.noise}`).toBe(0);
      expect(r.at60.wrong, `noise ${r.noise} at 60 Hz`).toBe(0);
      if (r.noise <= 0.06) expect(r.at200.ok, `noise ${r.noise}`).toBe(r.at200.total);
      if (r.noise <= 0.03) expect(r.at60.ok, `noise ${r.noise} at 60 Hz`).toBe(r.at60.total);
      if (r.noise > 0.03 && r.noise <= 0.06) expect(r.at60.ok / r.at60.total).toBeGreaterThan(0.85);
      if (r.noise >= 0.1) {
        expect(r.at200.ok, `noise ${r.noise}`).toBeLessThanOrEqual(1);
        expect(r.at60.ok, `noise ${r.noise} at 60 Hz`).toBeLessThanOrEqual(1);
      }
      if (r.noise >= 0.15) {
        expect(r.at200.noSignal, `noise ${r.noise}`).toBe(r.at200.total);
        expect(r.at60.noSignal, `noise ${r.noise} at 60 Hz`).toBe(r.at60.total);
      }
    }
    // Success falls with noise; it does not come back.
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.at200.ok).toBeLessThanOrEqual(rows[i - 1]!.at200.ok);
  });

  it('decode success against signal strength (noise fixed at 0.02 m/s^2)', () => {
    // LIMIT. The motor shows up as amplitude * 0.9 in the envelope, on a noise
    // floor of about 0.04. At 200 Hz everything decodes down to an amplitude
    // of 0.085 (peak/floor 2.6); at 0.07 (2.2) most attempts end as "no
    // signal", and at 0.05 all of them do. 60 and 40 Hz need more: the gate is
    // higher there (rougher envelope), they are clean from 0.2 up and lose a
    // few frames between 0.15 and 0.1. No wrong message at any strength.
    const levels = [0.3, 0.2, 0.15, 0.12, 0.1, 0.085, 0.07, 0.05, 0.03];
    const rows = levels.map((amplitude) => ({
      amplitude,
      snr: sense(simulateAccel(compile(MESSAGES[0]).segments, { amplitude })).snr,
      at200: runTable({ amplitude }),
      linear: runTable({ amplitude, linear: true }),
      at60: runTable({ amplitude, rate: 60 }),
      at40: runTable({ amplitude, rate: 40 }),
    }));
    console.log(
      ['amplitude | peak/floor at 200 Hz | 200 Hz | 200 Hz linear motor | 60 Hz | 40 Hz']
        .concat(
          rows.map(
            (r) =>
              `${r.amplitude} | ${r.snr.toFixed(2)} | ${show('', r.at200).slice(2)} | ${show('', r.linear).slice(2)} | ${show('', r.at60).slice(2)} | ${show('', r.at40).slice(2)}`,
          ),
        )
        .join('\n'),
    );
    for (const r of rows) {
      const label = `amplitude ${r.amplitude}`;
      for (const t of [r.at200, r.linear, r.at60, r.at40]) expect(t.wrong, label).toBe(0);
      if (r.amplitude >= 0.085) {
        expect(r.at200.ok, label).toBe(r.at200.total);
        expect(r.linear.ok, label).toBe(r.linear.total);
      }
      if (r.amplitude >= 0.2) {
        expect(r.at60.ok, label).toBe(r.at60.total);
        expect(r.at40.ok, label).toBe(r.at40.total);
      }
      if (r.amplitude >= 0.1) {
        expect(r.at60.ok / r.at60.total, label).toBeGreaterThan(0.8);
        expect(r.at40.ok / r.at40.total, label).toBeGreaterThan(0.8);
      }
      if (r.amplitude === 0.07) {
        // The edge: found sometimes, and then read correctly.
        expect(r.at200.ok, label).toBeGreaterThan(0);
        expect(r.at200.ok, label).toBeLessThan(r.at200.total / 2);
        expect(r.at200.noSignal + r.at200.ok, label).toBe(r.at200.total);
      }
      if (r.amplitude <= 0.05) {
        for (const t of [r.at200, r.linear, r.at60]) expect(t.noSignal, label).toBe(t.total);
        expect(r.at40.ok, label).toBe(0);
      }
    }
  });

  it('always reports real floor, peak and snr, signal or not', () => {
    const pattern = compile({ type: 'battery', value: 73 });
    const cases: AccelSample[][] = [
      simulateAccel(pattern.segments),
      simulateAccel(pattern.segments, { amplitude: 0.03 }), // far too weak
      quiet(5000),
      quiet(5000, { noise: 0 }),
      simulateAccel(pattern.segments, { rate: 30 }), // too slow
    ];
    for (const samples of cases) {
      const s = sense(samples);
      for (const v of [s.floor, s.peak, s.snr, s.threshold]) expect(Number.isFinite(v)).toBe(true);
      expect(s.floor).toBeGreaterThan(0);
      expect(s.snr).toBeCloseTo(s.peak / s.floor, 6);
      expect(s.threshold).toBeGreaterThanOrEqual(s.floor);
      expect(s.envelope.length).toBeGreaterThan(0);
    }
    // The floor does not move when the buffer is almost all vibration: one gap is enough.
    const withLead = sense(simulateAccel(pattern.segments, { leadMs: 3000, tailMs: 3000 }));
    const noLead = sense(simulateAccel(pattern.segments, { leadMs: 0, tailMs: 0 }));
    expect(noLead.hasSignal).toBe(true);
    expect(noLead.floor / withLead.floor).toBeGreaterThan(0.7);
    expect(noLead.floor / withLead.floor).toBeLessThan(1.6);
    // A weak signal gives a number the screen can show, even though it is refused.
    const weak = sense(simulateAccel(pattern.segments, { amplitude: 0.05 }));
    expect(weak.hasSignal).toBe(false);
    expect(weak.snr).toBeGreaterThan(1.4);
    expect(weak.snr).toBeLessThan(2.5);
  });

  it('never sees a signal in noise alone, at any rate or buffer length', () => {
    for (const rate of [200, 100, 60, 50, 40]) {
      let worst = 0;
      for (let seed = 1; seed <= 60; seed++) {
        for (const ms of [1500, 5000, 15000]) {
          const samples = quiet(ms, { rate, seed, tilt: seed % 2 === 0, noise: seed % 3 === 0 ? 0.05 : 0.02 });
          const s = sense(samples);
          worst = Math.max(worst, s.snr);
          expect(s.hasSignal, `${rate} Hz, ${ms} ms, seed ${seed}`).toBe(false);
        }
      }
      // Measured: about 1.6 at 200 Hz, up to about 2.8 at 40 Hz, where the gate is 3.6.
      expect(worst).toBeLessThan(rate >= 200 ? 2 : 3.2);
    }
  });

  it('decode success against sample rate (175 Hz motor, steady timestamps)', () => {
    // LIMIT. All messages decode from 200 Hz down to 40 Hz. Below 40 Hz the
    // receiver refuses: an earlier version of this test found wrong messages
    // at 20 and 30 Hz (too few samples per pulse), so such data is not read.
    const rates = [200, 100, 60, 50, 40, 30, 25, 20];
    const rows = rates.map((rate) => ({ rate, tally: runTable({ rate }) }));
    console.log(rows.map((r) => show(`${r.rate} Hz`, r.tally)).join('\n'));
    for (const r of rows) {
      if (r.rate >= 40) expect(r.tally, `${r.rate} Hz`).toMatchObject({ ok: r.tally.total, wrong: 0 });
      else expect(r.tally, `${r.rate} Hz`).toMatchObject({ ok: 0, wrong: 0, noSignal: r.tally.total });
    }
  });

  it('refuses a sensor slower than 40 Hz and says why', () => {
    const message = { type: 'battery', value: 73 };
    const pattern = compile(message);
    for (const rate of [39, 30, 20, 10]) {
      const samples = simulateAccel(pattern.segments, { rate, tailMs: 3500 });
      const decoded = decodeSamples(samples);
      expect(decoded.result, `${rate} Hz`).toBeNull();
      expect(decoded.error, `${rate} Hz`).toMatch(/too slow/);
      expect(decoded.error, `${rate} Hz`).toContain(`${rate} Hz`);
      expect(decoded.sense).toMatchObject({ tooSlow: true, hasSignal: false, segments: [] });
      expect(decoded.sense.snr).toBeGreaterThan(0); // the meter still works
      const events = stream(new Receiver(), samples).events.map((e) => e.event);
      expect(events.filter((e) => e.kind === 'message'), `${rate} Hz`).toEqual([]);
    }
    // At 30 Hz the vibration is still noticed, so the receiver can explain itself.
    const events = stream(new Receiver(), simulateAccel(pattern.segments, { rate: 30, tailMs: 3500 })).events;
    expect(events.length).toBe(1);
    expect(events[0]!.event).toMatchObject({ kind: 'unreadable' });
    if (events[0]!.event.kind === 'unreadable') expect(events[0]!.event.reason).toMatch(/too slow/);
    // 40 Hz itself is accepted, also with jittered timestamps.
    expect(sense(simulateAccel(pattern.segments, { rate: 40 })).tooSlow).toBe(false);
    expect(sense(simulateAccel(pattern.segments, { rate: 40, jitterMs: 2 })).tooSlow).toBe(false);
    expect(decodeSamples(simulateAccel(pattern.segments, { rate: 40 })).result?.message).toEqual(canonical(message));
  });

  it('motor frequency against a 200 Hz sensor, rotating and linear motors', () => {
    // LIMIT. A motor within about 2 Hz of the sample rate (198 to 202 Hz here)
    // aliases to an almost constant offset and is removed with gravity; that
    // band is lost for both kinds of motor. A linear motor (all axes in step)
    // is also shaky one more Hz out (197 and 203 Hz), where its envelope beats
    // slowly. Everything from 150 to 196 and from 204 to 240 Hz decodes.
    //
    // Inside the dead band the edges of the pulses still leak through, and a
    // frame that is played only once can then be misread as a different valid
    // message (2 of 260 rotating-motor attempts in this run). The counter
    // below shows it; repeated frames were never misread.
    const band = [150, 160, 170, 175, 180, 185, 190, 193, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 207, 210, 215, 220, 230, 240];
    const rows = band.map((motorHz) => ({
      motorHz,
      rotating: runTable({ motorHz }),
      linear: runTable({ motorHz, linear: true }),
    }));
    console.log(
      ['motor Hz | rotating | linear']
        .concat(rows.map((r) => `${r.motorHz} | ${show('', r.rotating).slice(2)} | ${show('', r.linear).slice(2)}`))
        .join('\n'),
    );
    let misread = 0;
    for (const r of rows) {
      const label = `${r.motorHz} Hz`;
      const off = Math.abs(r.motorHz - 200);
      misread += r.rotating.wrong + r.linear.wrong;
      expect(r.rotating.wrongRepeated + r.linear.wrongRepeated, label).toBe(0);
      if (off >= 4) {
        expect(r.rotating, label).toMatchObject({ ok: r.rotating.total, wrong: 0 });
        expect(r.linear, label).toMatchObject({ ok: r.linear.total, wrong: 0 });
      } else if (off === 3) {
        expect(r.rotating, label).toMatchObject({ ok: r.rotating.total, wrong: 0 });
        expect(r.linear.ok / r.linear.total, label).toBeGreaterThan(0.9);
        expect(r.linear.wrong, label).toBe(0);
      } else {
        expect(r.rotating.ok, label).toBeLessThanOrEqual(1);
        expect(r.linear.ok, label).toBeLessThanOrEqual(1);
      }
    }
    expect(misread).toBeLessThanOrEqual(3);
  });

  it('is blind when the motor frequency is a whole multiple of the sample rate', () => {
    // Same blind spot at other rates: 180 Hz at 60 Hz, 200 Hz at 50 Hz.
    const pattern = compile({ type: 'battery', value: 73 });
    for (const sim of [{ rate: 60, motorHz: 180 }, { rate: 200, motorHz: 200 }, { rate: 50, motorHz: 200 }] as SimOptions[]) {
      for (const linear of [false, true]) {
        expect(decodeSamples(simulateAccel(pattern.segments, { ...sim, linear })).result, JSON.stringify(sim)).toBeNull();
      }
    }
    // A few Hz away it is back.
    for (const sim of [{ rate: 60, motorHz: 185 }, { rate: 200, motorHz: 205 }, { rate: 200, motorHz: 235 }] as SimOptions[]) {
      const t = runTable(sim);
      expect(t, show(JSON.stringify(sim), t)).toMatchObject({ ok: t.total, wrong: 0 });
    }
  });

  it('a linear motor at 60 Hz sampling: nearly all messages', () => {
    // 175 Hz at 60 Hz is a 5 Hz alias, the slow-beat case for a linear motor.
    const t = runTable({ rate: 60, linear: true });
    console.log(show('linear motor, 60 Hz', t));
    expect(t.wrong).toBe(0);
    expect(t.ok / t.total).toBeGreaterThan(0.9);
  });

  it('motor ring-down: how slowly the motor may stop', () => {
    // LIMIT. fallMs is the time constant of the decay after the drive stops
    // (the default is 60 ms; an unbraked LRA can need a few hundred ms to come
    // to rest). A ringing motor fills the gaps. At the default tempo (gaps of
    // 150 ms) everything decodes up to a time constant of 120 ms, part of it
    // at 150 ms and nothing at 200 ms. At the slow tempo (gaps of 240 ms) it
    // holds up to 200 ms and fails at 300 ms. Near the edge single frames are
    // sometimes misread, so the limit is not safe to approach. Estimating the
    // bias from the shortest pulse and gap before decoding was tried and
    // changed none of these numbers: the gaps are lost in detection, before
    // the decoder sees them.
    const rows: { linear: boolean; fallMs: number; unit: number; tally: Tally }[] = [];
    for (const linear of [false, true]) {
      for (const fallMs of [60, 90, 120, 150, 200, 300]) {
        for (const unit of [150, 240]) rows.push({ linear, fallMs, unit, tally: runTable({ fallMs, linear }, 1, [unit]) });
      }
    }
    console.log(
      rows.map((r) => show(`${r.linear ? 'linear' : 'rotating'}, fall ${r.fallMs} ms, unit ${r.unit}`, r.tally)).join('\n'),
    );
    for (const r of rows) {
      const label = `${r.linear ? 'linear' : 'rotating'} fall ${r.fallMs} unit ${r.unit}`;
      const all = { ok: r.tally.total, wrong: 0 };
      if (r.fallMs <= 120) expect(r.tally, label).toMatchObject(all);
      if (r.unit === 240 && r.fallMs <= 200) expect(r.tally, label).toMatchObject(all);
      if (r.unit === 150 && r.fallMs === 150) {
        expect(r.tally.ok, label).toBeGreaterThan(r.tally.total / 2);
        expect(r.tally.ok, label).toBeLessThan(r.tally.total);
      }
      if (r.unit === 150 && r.fallMs >= 200) expect(r.tally.ok, label).toBe(0);
      if (r.fallMs === 300) expect(r.tally.ok, label).toBeLessThanOrEqual(3);
      expect(r.tally.wrong, label).toBeLessThanOrEqual(3);
    }
    // Misreads exist beyond the limit; this is the count the comment above refers to.
    const misread = rows.reduce((sum, r) => sum + r.tally.wrong, 0);
    expect(misread).toBeGreaterThan(0);
    expect(misread).toBeLessThanOrEqual(8);
  });
});

describe('no false messages', () => {
  const cases: Record<string, () => AccelSample[]> = {
    'pure noise': () => quiet(20000, { noise: 0.05, seed: 3 }),
    'pure noise at 60 Hz': () => quiet(20000, { noise: 0.05, rate: 60, seed: 4 }),
    'a still phone': () => quiet(20000, { noise: 0 }),
    'slow tilt alone': () => quiet(20000, { tilt: true, seed: 5 }),
    'slow tilt alone, no noise': () => quiet(20000, { tilt: true, noise: 0 }),
    'a single knock': () =>
      // One 30 ms spike, ten times stronger than the motor would be.
      quiet(12000, { seed: 6 }).map((s) => (s.t >= 4000 && s.t < 4030 ? { ...s, z: s.z + (s.t % 10 < 5 ? 3 : -3) } : s)),
    'a single knock at 60 Hz': () =>
      quiet(12000, { seed: 7, rate: 60 }).map((s) => (s.t >= 4000 && s.t < 4030 ? { ...s, z: s.z + 3 } : s)),
  };

  for (const [name, make] of Object.entries(cases)) {
    it(`${name}: no message, in one piece or streamed`, () => {
      const samples = make();
      expect(samples.length).toBeGreaterThan(500);
      expect(decodeSamples(samples).result).toBeNull();
      const { events } = stream(new Receiver(), samples);
      expect(events.filter((e) => e.event.kind === 'message')).toEqual([]);
      // Nothing here has three pulses, so the receiver stays silent altogether.
      expect(events).toEqual([]);
    });
  }

  it('sees no signal at all in noise, stillness and tilt', () => {
    for (const name of ['pure noise', 'pure noise at 60 Hz', 'a still phone', 'slow tilt alone', 'slow tilt alone, no noise']) {
      const s = sense(cases[name]!());
      expect(s.hasSignal, name).toBe(false);
      expect(s.segments, name).toEqual([]);
    }
  });

  it('does not decode a knock that lands next to nothing, whatever the buffer length', () => {
    for (const ms of [600, 1500, 5000]) {
      const samples = quiet(ms, { seed: ms }).map((s) => (s.t >= 300 && s.t < 330 ? { ...s, x: s.x + 2 } : s));
      expect(decodeSamples(samples).result, `${ms} ms`).toBeNull();
    }
  });
});

describe('Receiver', () => {
  const first = { type: 'battery', value: 73, urgency: 'normal' };
  const second = { type: 'nav', direction: 'left', distance: 'near', urgency: 'high' };

  it('emits exactly one message, once the quiet period has passed', () => {
    const pattern = compile(first);
    const samples = simulateAccel(pattern.segments, { leadMs: 800, tailMs: 4000, seed: 7 });
    const { events } = stream(new Receiver(), samples, 100);
    expect(events.length).toBe(1);
    const { at, event } = events[0]!;
    expect(event.kind).toBe('message');
    if (event.kind !== 'message') return;
    expect(event.result.message).toEqual(canonical(first));
    expect(event.sense.segments.length).toBe(pattern.segments.length);
    // Not before 2500 ms of silence, and not much later than one batch after it.
    const end = 800 + pattern.durationMs;
    expect(at - end).toBeGreaterThanOrEqual(2400);
    expect(at - end).toBeLessThan(2500 + 250);
  });

  it('does not cut a repeated frame in two at slow tempo', () => {
    // The gap between repeats is 1920 ms at unit 240 (2080 at the slowest
    // tempo, unit 260): the default quiet period of 2500 ms must outlast it.
    for (const unit of [240, 260]) {
      const pattern = compile(first, { timing: makeTiming({ unit, repeat: 2 }) });
      expect(Math.max(...pattern.segments.filter((s) => !s.on).map((s) => s.ms))).toBeLessThan(2500);
      const samples = simulateAccel(pattern.segments, { leadMs: 500, tailMs: 3500, seed: 8 });
      const { events } = stream(new Receiver(), samples);
      expect(events.length, `unit ${unit}`).toBe(1);
      const event = events[0]!.event;
      expect(event.kind).toBe('message');
      if (event.kind === 'message') expect(event.result.repeats).toBe(2);
    }
  });

  it('emits two messages sent 4 s apart, in order', () => {
    const a = compile(first).segments;
    const b = compile(second).segments;
    const both: RawSegment[] = [...a, { on: false, ms: 4000 }, ...b];
    const samples = simulateAccel(both, { leadMs: 800, tailMs: 3500, seed: 9 });

    const streamed = stream(new Receiver(), samples, 100).events;
    expect(streamed.map((e) => e.event.kind)).toEqual(['message', 'message']);
    const messages = streamed.map((e) => (e.event.kind === 'message' ? e.event.result.message : null));
    expect(messages).toEqual([canonical(first), canonical(second)]);
    expect(streamed[0]!.at).toBeLessThan(streamed[1]!.at);

    // The same recording handed over in one go gives the same two events.
    const atOnce = new Receiver().push(samples);
    expect(atOnce.map((e) => (e.kind === 'message' ? e.result.message : null))).toEqual(messages);
  });

  it('reports a damaged burst as unreadable, not as a message', () => {
    // A valid pattern with one pulse missing from the class glyph.
    const segments: RawSegment[] = compile({ type: 'battery', value: 73 }).segments.slice(0, 2);
    segments.push({ on: true, ms: 150 }, { on: false, ms: 600 }, { on: true, ms: 150 }, { on: false, ms: 150 }, { on: true, ms: 150 });
    const { events } = stream(new Receiver(), simulateAccel(segments, { tailMs: 3500 }));
    expect(events.length).toBe(1);
    expect(events[0]!.event.kind).toBe('unreadable');
    if (events[0]!.event.kind === 'unreadable') expect(events[0]!.event.reason.length).toBeGreaterThan(0);
  });

  it('honours a custom quiet period', () => {
    const pattern = compile(first);
    const samples = simulateAccel(pattern.segments, { leadMs: 500, tailMs: 2000, seed: 3 });
    expect(stream(new Receiver(), samples).events.length).toBe(0); // 2 s of quiet is not enough by default
    expect(stream(new Receiver({ quietMs: 1500 }), samples).events.length).toBe(1);
  });

  it('does not let the buffer grow without bound', () => {
    // Two minutes of an idle table: only about a second is kept.
    const idle = stream(new Receiver(), quiet(120000, { seed: 2 }));
    expect(idle.events).toEqual([]);
    expect(idle.maxSize).toBeLessThan(200 * 1.5);

    // A motor that never stops (or a washing machine on the same table): capped by maxBufferMs.
    const hum: RawSegment[] = [];
    for (let i = 0; i < 150; i++) hum.push({ on: true, ms: 200 }, { on: false, ms: 200 });
    hum.push({ on: true, ms: 200 });
    const busy = stream(new Receiver({ maxBufferMs: 5000 }), simulateAccel(hum, { seed: 2 }));
    expect(busy.maxSize).toBeLessThanOrEqual(200 * 5 + 40);

    // After a message has been delivered its samples are gone.
    const receiver = new Receiver();
    const done = stream(receiver, simulateAccel(compile(first).segments, { tailMs: 4000 }));
    expect(done.events.length).toBe(1);
    expect(receiver.size).toBeLessThan(200 * 1.5);
  });

  it('gives a live snapshot and forgets everything on reset', () => {
    const receiver = new Receiver();
    const pattern = compile(first);
    const samples = simulateAccel(pattern.segments, { leadMs: 500, tailMs: 0 });
    expect(receiver.push(samples)).toEqual([]); // still playing as far as it knows
    const live = receiver.snapshot();
    expect(live.hasSignal).toBe(true);
    expect(live.snr).toBeGreaterThan(4);
    expect(live.envelope.length).toBeGreaterThan(0);
    receiver.reset();
    expect(receiver.size).toBe(0);
    expect(receiver.snapshot().hasSignal).toBe(false);
    expect(receiver.push([])).toEqual([]);
  });
});

describe('probe', () => {
  const spec = { symbolMs: 200, bits: 64, seed: 5 };
  const through = (s: typeof spec, sim: SimOptions = {}) =>
    readProbe(sense(simulateAccel(probeSegments(s), { seed: 3, ...sim })).segments, s);

  it('makes the same bits on both phones for the same seed', () => {
    expect(probeBits(spec)).toEqual(probeBits({ ...spec }));
    expect(probeBits(spec)).not.toEqual(probeBits({ ...spec, seed: 6 }));
    expect(probeBits(spec).length).toBe(64);
    expect(new Set(probeBits({ ...spec, bits: 400 }))).toEqual(new Set([0, 1]));
    // Roughly balanced, so the motor is on about half the time.
    const ones = probeBits({ ...spec, bits: 400 }).reduce((a, b) => a + b, 0);
    expect(ones).toBeGreaterThan(150);
    expect(ones).toBeLessThan(250);
    expect(probeBits({ ...spec, bits: 0 })).toEqual([]);
  });

  it('builds a pattern that starts and ends on, with whole symbols only', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const s = { symbolMs: 120, bits: 31, seed };
      const segments = probeSegments(s);
      segments.forEach((seg, i) => {
        expect(seg.on).toBe(i % 2 === 0);
        expect(seg.ms % 120).toBe(0);
      });
      expect(segments[segments.length - 1]!.on).toBe(true);
      // Preamble 1 0 1 0 1 1 0 0: its first five runs never depend on the data.
      expect(segments.slice(0, 5).map((x) => x.ms / 120)).toEqual([1, 1, 1, 1, 2]);
      const symbols = segments.reduce((sum, x) => sum + x.ms, 0) / 120;
      const stop = probeBits(s)[30] === 0 ? 1 : 0;
      expect(symbols).toBe(8 + 31 + stop);

      const wave = probeWaveform(s);
      expect(wave.timings).toEqual(segments.map((x) => x.ms));
      expect(wave.amplitudes).toEqual(segments.map((x) => (x.on ? 255 : 0)));
    }
  });

  it('reads its own pattern back without errors, with and without a stop bit', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const s = { symbolMs: 90, bits: 50, seed };
      const reading = readProbe(probeSegments(s), s);
      expect(reading).toMatchObject({ synced: true, errors: 0, ber: 0, biasMs: 0 });
      expect(reading.received).toEqual(probeBits(s));
      expect(reading.expected).toEqual(probeBits(s));
    }
  });

  it('measures and removes a duration bias, and does not let clock drift add up', () => {
    // Every "on" 40 ms too long, every "off" 40 ms too short, and a sender clock 3% fast.
    const bent = probeSegments(spec).map((s) => ({ on: s.on, ms: (s.on ? s.ms + 40 : s.ms - 40) * 0.97 }));
    const reading = readProbe(bent, spec);
    expect(reading).toMatchObject({ synced: true, errors: 0 });
    expect(reading.biasMs).toBeGreaterThan(25);
    expect(reading.biasMs).toBeLessThan(45);
  });

  it('counts missing and extra bits as errors without losing the rest', () => {
    const segments = probeSegments(spec);
    // Stretch one data run by a symbol (an extra bit) and shrink another (a missing bit).
    const damaged = segments.map((s) => ({ ...s }));
    damaged[9]!.ms += spec.symbolMs;
    const long = damaged.findIndex((s, i) => i > 14 && s.ms >= 2 * spec.symbolMs);
    damaged[long]!.ms -= spec.symbolMs;
    const reading = readProbe(damaged, spec);
    expect(reading.synced).toBe(true);
    expect(reading.errors).toBe(2);
    expect(reading.ber).toBeCloseTo(2 / 64);
    expect(reading.received.length).toBe(64);

    const extra = segments.map((s) => ({ ...s }));
    extra[9]!.ms += spec.symbolMs;
    expect(readProbe(extra, spec)).toMatchObject({ synced: true, errors: 1 });
    expect(readProbe(extra, spec).received.length).toBe(65);
  });

  it('reads 200 ms symbols through the simulated table with no errors', () => {
    // At the simulator's default noise (0.02) and at half of it.
    for (const noise of [0.02, 0.01]) {
      const reading = through(spec, { noise });
      expect(reading, `noise ${noise}`).toMatchObject({ synced: true, errors: 0, ber: 0 });
      expect(Math.abs(reading.biasMs)).toBeLessThan(30);
      // 64 bits in 72 or 73 symbols of 200 ms: a little under 5 bits per second.
      expect(reading.bitsPerSecond).toBeGreaterThan(4);
      expect(reading.bitsPerSecond).toBeLessThan(5);
      expect(through(spec, { rate: 60, noise }), `noise ${noise} at 60 Hz`).toMatchObject({ synced: true, ber: 0 });
    }
    // Several seeds of data and of noise, default noise.
    for (let seed = 1; seed <= 8; seed++) {
      const s = { ...spec, seed };
      expect(through(s, { seed: seed + 20 }), `seed ${seed}`).toMatchObject({ synced: true, ber: 0 });
    }
  });

  it('shows the error rate rising as symbols get shorter than the motor can follow', () => {
    // LIMIT. The simulated motor needs 35 ms to spin up and 60 ms to spin down.
    // Symbols of 80 ms and more read cleanly at 200 Hz; at 60 ms and below the
    // gaps close and the probe is lost altogether. Same result at the default
    // noise (0.02) and at half of it.
    for (const noise of [0.02, 0.01]) {
      const rows = [200, 150, 100, 80, 60, 40, 20].map((symbolMs) => {
        const s = { ...spec, symbolMs };
        return { symbolMs, ...through(s, { noise }) };
      });
      console.log(
        rows
          .map((r) => `probe ${r.symbolMs} ms, noise ${noise}: synced ${r.synced}, ber ${r.ber.toFixed(3)}, bias ${r.biasMs.toFixed(1)} ms, ${r.bitsPerSecond.toFixed(1)} bit/s`)
          .join('\n'),
      );
      const ber = (ms: number) => rows.find((r) => r.symbolMs === ms)!.ber;
      for (const ms of [200, 150, 100]) expect(ber(ms), `${ms} ms`).toBe(0);
      for (const ms of [40, 20]) expect(ber(ms), `${ms} ms`).toBeGreaterThan(0.25);
      expect(ber(20)).toBeGreaterThan(ber(200));
      // What the app would pick from these readings.
      expect(chooseSymbolMs(rows)).toBeLessThanOrEqual(100);
      expect(chooseSymbolMs(rows)).toBeGreaterThanOrEqual(60);
    }
  });

  it('says so when there is no probe to read', () => {
    const random = mulberry32(11);
    const garbage: RawSegment[][] = [
      [],
      [{ on: true, ms: 200 }],
      [{ on: false, ms: 900 }],
      compile({ type: 'battery', value: 73 }).segments,
      Array.from({ length: 41 }, (_, i) => ({ on: i % 2 === 0, ms: 900 + random() * 2000 })),
      Array.from({ length: 41 }, (_, i) => ({ on: i % 2 === 0, ms: 5 + random() * 20 })),
    ];
    for (const segments of garbage) {
      const reading = readProbe(segments, spec);
      expect(reading.synced).toBe(false);
      expect(reading.ber).toBe(1);
      expect(reading.errors).toBe(64);
      expect(reading.bitsPerSecond).toBe(0);
      expect(reading.expected).toEqual(probeBits(spec));
    }
    expect(readProbe(probeSegments(spec), { ...spec, symbolMs: 0 }).synced).toBe(false);
    // Noise on the table: sense finds nothing, so there is nothing to sync to.
    expect(readProbe(sense(quiet(8000)).segments, spec).synced).toBe(false);
  });

  it('picks the fastest symbol length that is still clean enough', () => {
    const readings = [
      { symbolMs: 200, ber: 0 },
      { symbolMs: 120, ber: 0.02 },
      { symbolMs: 80, ber: 0.05 },
      { symbolMs: 50, ber: 0.3 },
    ];
    expect(chooseSymbolMs(readings)).toBe(80);
    expect(chooseSymbolMs(readings, 0.01)).toBe(200);
    expect(chooseSymbolMs(readings, 0.5)).toBe(50);
    expect(chooseSymbolMs([{ symbolMs: 50, ber: 0.3 }])).toBeNull();
    expect(chooseSymbolMs([])).toBeNull();
  });
});

describe('knocks around a message', () => {
  const message = { type: 'battery', value: 73, urgency: 'normal' };

  /** A knock on the table: 80 ms of strong, fast shaking, about seven times the motor. */
  const knock = (samples: AccelSample[], at: number): AccelSample[] =>
    samples.map((s, i) => (s.t >= at && s.t < at + 80 ? { ...s, z: s.z + (i % 2 ? 2 : -2), x: s.x + (i % 2 ? -1 : 1) } : s));

  it('reads a message that follows a knock by 1.5 s', () => {
    const pattern = compile(message);
    // The message starts at 3000 ms, the knock ends 1500 ms before that.
    const samples = knock(simulateAccel(pattern.segments, { leadMs: 3000, tailMs: 3500, seed: 4 }), 1420);
    // The knock is really in there: sense() sees one more pulse than the pattern has.
    expect(sense(samples).segments.length).toBe(pattern.segments.length + 2);

    const streamed = stream(new Receiver(), samples).events;
    expect(streamed.length).toBe(1);
    expect(streamed[0]!.event.kind).toBe('message');
    if (streamed[0]!.event.kind === 'message') {
      expect(streamed[0]!.event.result.message).toEqual(canonical(message));
      expect(streamed[0]!.event.sense.segments.length).toBe(pattern.segments.length);
      expect(Math.abs(streamed[0]!.event.sense.startT - 3000)).toBeLessThan(40);
    }
    // Handed over in one piece, the same.
    const atOnce = new Receiver().push(samples);
    expect(atOnce.map((e) => (e.kind === 'message' ? e.result.message : e.kind))).toEqual([canonical(message)]);
  });

  it('reads a message with a knock 1.5 s after it, and a repeated frame between two knocks', () => {
    const pattern = compile(message, { timing: makeTiming({ repeat: 2 }) });
    const end = 3000 + pattern.durationMs;
    const samples = knock(knock(simulateAccel(pattern.segments, { leadMs: 3000, tailMs: 6000, seed: 5 }), 1420), end + 1500);
    const events = stream(new Receiver(), samples).events;
    expect(events.length).toBe(1);
    expect(events[0]!.event.kind).toBe('message');
    if (events[0]!.event.kind === 'message') {
      expect(events[0]!.event.result.message).toEqual(canonical(message));
      expect(events[0]!.event.result.repeats).toBe(2);
    }
  });

  it('reads a message after three knocks 2 s apart', () => {
    const pattern = compile(message);
    let samples = simulateAccel(pattern.segments, { leadMs: 7000, tailMs: 3500, seed: 6 });
    for (const at of [1000, 3000, 5000]) samples = knock(samples, at);
    const { events, maxSize } = stream(new Receiver(), samples);
    expect(events.map((e) => e.event.kind)).toEqual(['message']);
    if (events[0]!.event.kind === 'message') expect(events[0]!.event.result.message).toEqual(canonical(message));
    // The knocks were let go as they went by: the buffer never held them and the message together.
    expect(maxSize).toBeLessThan(((pattern.durationMs + 2500 + 3500) / 1000) * 200);
  });

  it('knocks alone, for a minute: no message, no event, bounded buffer', () => {
    for (const everyMs of [2000, 3000, 700]) {
      let samples = quiet(60000, { seed: 7 });
      for (let at = 1000; at < 59000; at += everyMs) samples = knock(samples, at);
      const { events, maxSize } = stream(new Receiver({ maxBufferMs: 20000 }), samples);
      expect(events.filter((e) => e.event.kind === 'message'), `every ${everyMs} ms`).toEqual([]);
      if (everyMs >= 2000) {
        // Isolated knocks: dropped one by one, a few seconds of samples at most.
        expect(events, `every ${everyMs} ms`).toEqual([]);
        expect(maxSize, `every ${everyMs} ms`).toBeLessThan(200 * 6);
      } else {
        // Knocking faster than the knock rule can tell apart is one endless
        // burst: it is held back by maxBufferMs and nothing else.
        expect(maxSize, `every ${everyMs} ms`).toBeLessThanOrEqual(200 * 20 + 40);
      }
    }
  });

  it('does not use the knock rule to rescue a damaged repeat', () => {
    // The second copy of the frame lost its last pulse. That is damage, not a
    // knock, and the burst must stay unreadable instead of passing as one copy.
    const pattern = compile(message, { timing: makeTiming({ repeat: 2 }) });
    const damaged: RawSegment[] = pattern.segments.slice(0, -2);
    const events = stream(new Receiver(), simulateAccel(damaged, { tailMs: 3500 })).events;
    expect(events.map((e) => e.event.kind)).toEqual(['unreadable']);
  });
});

describe('Receiver cost', () => {
  it('reuses the result of push() in snapshot() instead of working it out again', () => {
    const receiver = new Receiver();
    const samples = simulateAccel(compile({ type: 'battery', value: 73 }).segments, { leadMs: 500, tailMs: 0 });
    receiver.push(samples);
    const first = receiver.snapshot();
    expect(first.hasSignal).toBe(true);
    expect(receiver.snapshot()).toBe(first); // the very same object
    // Nothing pushed, nothing changes.
    expect(receiver.push([])).toEqual([]);
    expect(receiver.push([{ t: NaN, x: 0, y: 0, z: 0 }])).toEqual([]);
    expect(receiver.snapshot()).toBe(first);
    // New samples, new result.
    const lastT = samples[samples.length - 1]!.t;
    receiver.push(quiet(300).map((s) => ({ ...s, t: s.t + lastT + 5 })));
    expect(receiver.snapshot()).not.toBe(first);
    receiver.reset();
    expect(receiver.snapshot().hasSignal).toBe(false);
  });

  it('gives the same events whether samples arrive one at a time or in batches', () => {
    const message = { type: 'nav', direction: 'left', distance: 'near', urgency: 'high' };
    const samples = simulateAccel(compile(message).segments, { leadMs: 800, tailMs: 4000, seed: 2 });
    const single = new Receiver();
    const one: ReceiverEvent[] = [];
    let fresh = 0;
    let before = single.snapshot();
    for (const s of samples) {
      one.push(...single.push([s]));
      const now = single.snapshot();
      if (now !== before) fresh++;
      before = now;
    }
    const batched = stream(new Receiver(), samples, 100).events.map((e) => e.event);
    expect(one.length).toBe(1);
    expect(one[0]!.kind).toBe('message');
    expect(one.map((e) => (e.kind === 'message' ? e.result.message : null))).toEqual(
      batched.map((e) => (e.kind === 'message' ? e.result.message : null)),
    );
    // One look per 50 ms of samples, not one per sample.
    expect(fresh).toBeLessThan(samples.length / 8);
    expect(fresh).toBeGreaterThan(samples.length / 12);
  });
});

describe('recordings as CSV', () => {
  it('round-trips samples exactly', () => {
    const samples = simulateAccel(compile({ type: 'battery', value: 73 }).segments, { jitterMs: 1, tilt: true });
    const text = samplesToCsv(samples);
    expect(text.split('\n')[0]).toBe('t_ms,x,y,z');
    expect(text.trimEnd().split('\n').length).toBe(samples.length + 1);
    expect(samplesFromCsv(text)).toEqual(samples);
    // A replayed recording decodes like the original.
    expect(decodeSamples(samplesFromCsv(text)).result?.message).toMatchObject({ type: 'battery', value: 73 });
    expect(samplesToCsv([])).toBe('t_ms,x,y,z\n');
    expect(samplesFromCsv(samplesToCsv([]))).toEqual([]);
  });

  it('reads files that went through a spreadsheet or a Windows editor', () => {
    const text = 't_ms,x,y,z\r\n0,0.1,-0.2,9.81\r\n\r\n5, 0.2 , 0.3, 9.8\r\nnot,a,row,here\r\n10,1,2\r\n15,1e-3,2,3,extra\r\n,,,\r\n';
    expect(samplesFromCsv(text)).toEqual([
      { t: 0, x: 0.1, y: -0.2, z: 9.81 },
      { t: 5, x: 0.2, y: 0.3, z: 9.8 },
      { t: 15, x: 0.001, y: 2, z: 3 },
    ]);
    expect(samplesFromCsv('')).toEqual([]);
  });
});
