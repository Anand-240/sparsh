import { describe, expect, it } from 'vitest';
import {
  CLASS,
  DEFAULT_DEVICE,
  DIRECTIONS,
  DISTANCES,
  HapticError,
  URGENCIES,
  canonical,
  checkCodebook,
  compile,
  decodeSegments,
  decodeWaveform,
  describe as describeMessage,
  digitGlyph,
  fromFrame,
  fromGlyphs,
  glyphDigit,
  glyphDistance,
  glyphHour,
  hourGlyph,
  longestRun,
  MAX_RUN,
  makeTiming,
  mulberry32,
  slotAlphabets,
  spell,
  toFrame,
  toWaveform,
  toWebVibrate,
} from '../../src/engine';
import type { DeviceProfile, Message } from '../../src/engine';

/** Every message the language can express, in canonical form. */
function allMessages(): Message[] {
  const out: Message[] = [];
  for (const urgency of URGENCIES) {
    for (let v = 0; v <= 100; v++) out.push({ type: 'battery', value: v, urgency, detail: 'exact' });
    for (let v = 0; v <= 90; v += 10) out.push({ type: 'battery', value: v, urgency, detail: 'coarse' });
    for (let h = 1; h <= 12; h++) {
      for (let m = 0; m < 60; m++) out.push({ type: 'time', hour: h, minute: m, urgency, detail: 'exact' });
      for (let m = 0; m < 60; m += 10) out.push({ type: 'time', hour: h, minute: m, urgency, detail: 'coarse' });
    }
    for (let v = 0; v <= 999; v++) out.push({ type: 'number', value: v, urgency });
    for (const direction of DIRECTIONS) {
      if (direction === 'arrive') out.push({ type: 'nav', direction, urgency });
      else for (const distance of DISTANCES) out.push({ type: 'nav', direction, distance, urgency });
    }
  }
  return out;
}

const AMPLITUDE_DEVICE: DeviceProfile = {
  ...DEFAULT_DEVICE,
  hasAmplitudeControl: true,
  minPulseMs: 60,
  minGapMs: 80,
  label: 'test LRA',
};

describe('codebook', () => {
  it('encodes digits as long = 5, short = 1', () => {
    expect(digitGlyph(1)).toBe('S');
    expect(digitGlyph(4)).toBe('SSSS');
    expect(digitGlyph(5)).toBe('L');
    expect(digitGlyph(7)).toBe('LSS');
    expect(digitGlyph(9)).toBe('LSSSS');
    expect(digitGlyph(0)).toBe('LL');
  });

  it('never needs more than five pulses for a digit', () => {
    for (let d = 0; d <= 9; d++) expect(digitGlyph(d).length).toBeLessThanOrEqual(5);
  });

  it('round-trips every digit and hour in both codebooks', () => {
    for (const codebook of ['bar5', 'count'] as const) {
      for (let d = 0; d <= 9; d++) expect(glyphDigit(digitGlyph(d, codebook), codebook)).toBe(d);
      for (let h = 1; h <= 12; h++) expect(glyphHour(hourGlyph(h, codebook), codebook)).toBe(h);
    }
  });

  it('rejects glyphs that are not canonical digits', () => {
    expect(glyphDigit('SL')).toBeNull();
    expect(glyphDigit('SSSSS')).toBeNull();
    expect(glyphDigit('LLS')).toBeNull();
    expect(glyphDigit('')).toBeNull();
    expect(glyphHour('LLSSS')).toBeNull();
  });

  it('rejects out-of-range digits and hours', () => {
    expect(() => digitGlyph(10)).toThrow(HapticError);
    expect(() => digitGlyph(-1)).toThrow(HapticError);
    expect(() => digitGlyph(1.5)).toThrow(HapticError);
    expect(() => hourGlyph(0)).toThrow(HapticError);
    expect(() => hourGlyph(13)).toThrow(HapticError);
  });

  it('has no duplicate glyph inside any slot', () => {
    for (const [slot, table] of Object.entries(slotAlphabets('bar5'))) {
      const glyphs = Object.values(table);
      expect(new Set(glyphs).size, slot).toBe(glyphs.length);
    }
  });

  it('spells a glyph in words', () => {
    expect(spell('LSS')).toBe('long short short');
  });
});

describe('grammar', () => {
  const messages = allMessages();

  it('covers a large message space', () => {
    expect(messages.length).toBeGreaterThan(5000);
  });

  it('round-trips every message through its frame', () => {
    for (const m of messages) {
      expect(fromFrame(toFrame(m))).toEqual(m);
    }
  });

  it('gives every message a different frame (no collisions)', () => {
    const seen = new Map<string, string>();
    for (const m of messages) {
      const key = toFrame(m).slots.map((s) => s.glyph).join('|');
      const text = JSON.stringify(m);
      expect(seen.get(key) ?? text, `collision on ${key}`).toBe(text);
      seen.set(key, text);
    }
    expect(seen.size).toBe(messages.length);
  });

  it('starts every frame with a start signal and a class', () => {
    for (const m of messages.slice(0, 400)) {
      const frame = toFrame(m);
      expect(frame.slots[0]!.name).toBe('sync');
      expect(frame.slots[1]!.name).toBe('class');
      expect(frame.slots[1]!.glyph).toBe(CLASS[m.type]);
    }
  });

  it('turns a 24-hour clock into a 12-hour one', () => {
    expect(canonical({ type: 'time', hour: 0, minute: 5 })).toMatchObject({ hour: 12, minute: 5 });
    expect(canonical({ type: 'time', hour: 14, minute: 35 })).toMatchObject({ hour: 2, minute: 35 });
    expect(canonical({ type: 'time', hour: 12, minute: 0 })).toMatchObject({ hour: 12 });
  });

  it('is idempotent: canonical(canonical(x)) equals canonical(x)', () => {
    for (const m of messages.slice(0, 600)) expect(canonical(canonical(m))).toEqual(canonical(m));
  });

  it('rounds coarse values down', () => {
    expect(canonical({ type: 'battery', value: 73, detail: 'coarse' })).toMatchObject({ value: 70 });
    expect(canonical({ type: 'battery', value: 100, detail: 'coarse' })).toMatchObject({ value: 90 });
    expect(canonical({ type: 'time', hour: 9, minute: 47, detail: 'coarse' })).toMatchObject({ minute: 40 });
  });

  it('uses two digits for battery, three only for 100', () => {
    expect(toFrame({ type: 'battery', value: 7 }).slots.length).toBe(4);
    expect(toFrame({ type: 'battery', value: 73 }).slots.length).toBe(4);
    expect(toFrame({ type: 'battery', value: 100 }).slots.length).toBe(5);
    expect(toFrame({ type: 'battery', value: 73, detail: 'coarse' }).slots.length).toBe(3);
  });

  it('rejects invalid messages with a readable HapticError', () => {
    const bad: unknown[] = [
      null,
      'battery',
      42,
      [],
      {},
      { type: 'sms' },
      { type: 'battery' },
      { type: 'battery', value: 101 },
      { type: 'battery', value: -1 },
      { type: 'battery', value: 7.5 },
      { type: 'battery', value: '73' },
      { type: 'battery', value: NaN },
      { type: 'battery', value: 50, urgency: 'panic' },
      { type: 'battery', value: 50, detail: 'vague' },
      { type: 'time', hour: 24, minute: 0 },
      { type: 'time', hour: 5, minute: 60 },
      { type: 'time', hour: 5 },
      { type: 'number', value: 1000 },
      { type: 'nav', direction: 'up', distance: 'near' },
      { type: 'nav', direction: 'left' },
      { type: 'nav', direction: 'left', distance: 'miles' },
    ];
    for (const input of bad) {
      expect(() => canonical(input), JSON.stringify(input)).toThrow(HapticError);
      expect(() => toFrame(input), JSON.stringify(input)).toThrow(HapticError);
    }
  });

  it('rejects glyph lists that are not a valid frame', () => {
    const bad: string[][] = [
      [],
      ['L', 'SL'],
      ['S', 'SL', 'S', 'S'], // bad start signal
      ['L', 'SSS', 'S', 'S'], // bad class
      ['L', 'SL', 'SL', 'S'], // not a digit
      ['L', 'SL', 'S', 'S', 'S'], // three battery digits that are not 100
      ['L', 'LS', 'S', 'LS', 'S'], // minute tens of 6
      ['L', 'LS', 'LLSSS', 'S', 'S'], // hour 13
      ['L', 'SS', 'LL', 'S'], // number with leading zero
      ['L', 'SS', 'S', 'S', 'S', 'S'], // four digits
      ['L', 'LL', 'LS'], // direction without distance
      ['L', 'LL', 'LSL', 'S'], // arrive with distance
      ['L', 'LL', 'LS', 'SSSS'], // bad distance
    ];
    for (const glyphs of bad) expect(() => fromGlyphs(glyphs), glyphs.join(' ')).toThrow(HapticError);
  });

  it('describes messages in plain language', () => {
    expect(describeMessage({ type: 'battery', value: 73 })).toBe('Battery 73 percent');
    expect(describeMessage({ type: 'battery', value: 73, detail: 'coarse' })).toBe('Battery about 70 percent');
    expect(describeMessage({ type: 'time', hour: 14, minute: 5 })).toBe('2:05');
    expect(describeMessage({ type: 'nav', direction: 'left', distance: 'near', urgency: 'high' })).toBe(
      'Turn left, near (high urgency)',
    );
    expect(describeMessage({ type: 'nav', direction: 'arrive' })).toBe('You have arrived');
  });
});

describe('compiler', () => {
  it('produces a waveform that alternates on and off and starts with on', () => {
    const pattern = compile({ type: 'battery', value: 73 });
    pattern.segments.forEach((s, i) => expect(s.on, `segment ${i}`).toBe(i % 2 === 0));
    expect(pattern.segments[pattern.segments.length - 1]!.on).toBe(true);
    const { timings, amplitudes } = toWaveform(pattern);
    expect(timings.length).toBe(amplitudes.length);
    expect(toWebVibrate(pattern)).toEqual(timings);
    expect(pattern.durationMs).toBe(timings.reduce((a, b) => a + b, 0));
  });

  it('never renders a pulse or gap the motor cannot produce', () => {
    const devices: DeviceProfile[] = [DEFAULT_DEVICE, AMPLITUDE_DEVICE, { ...DEFAULT_DEVICE, minPulseMs: 180, minGapMs: 200 }];
    for (const device of devices) {
      for (const unit of [60, 80, 120, 150, 200, 260, 400]) {
        const timing = makeTiming({ unit, group: true, repeat: 2 }, device);
        const pattern = compile({ type: 'time', hour: 11, minute: 49 }, { timing, device });
        for (const s of pattern.segments) {
          if (s.on) expect(s.ms).toBeGreaterThanOrEqual(device.minPulseMs);
          else expect(s.ms).toBeGreaterThanOrEqual(device.minGapMs);
        }
      }
    }
  });

  it('uses only full strength when the device has no amplitude control', () => {
    const { amplitudes } = toWaveform(compile({ type: 'number', value: 123 }, { device: DEFAULT_DEVICE }));
    expect(new Set(amplitudes)).toEqual(new Set([0, 255]));
  });

  it('adds a softer level for short pulses only when amplitude control exists', () => {
    const device = AMPLITUDE_DEVICE;
    const pattern = compile({ type: 'number', value: 123 }, { device, timing: makeTiming({}, device) });
    const levels = new Set(toWaveform(pattern).amplitudes);
    expect(levels).toEqual(new Set([0, 170, 255]));
    // The start signal is always strong.
    for (const s of pattern.segments.filter((x) => x.slot === 0 && x.on)) expect(s.amplitude).toBe(255);
    // "Full strength" (pocket mode) removes the soft level again.
    const loud = compile({ type: 'number', value: 123 }, { device, fullStrength: true });
    expect(new Set(toWaveform(loud).amplitudes)).toEqual(new Set([0, 255]));
  });

  it('explains its adaptations in notes', () => {
    expect(compile({ type: 'battery', value: 5 }).notes.join(' ')).toMatch(/rhythm alone/);
    expect(compile({ type: 'battery', value: 5 }, { device: AMPLITUDE_DEVICE }).notes.join(' ')).toMatch(/softer/);
    const none: DeviceProfile = { ...DEFAULT_DEVICE, hasVibrator: false };
    expect(compile({ type: 'battery', value: 5 }, { device: none }).notes.join(' ')).toMatch(/on screen/);
  });

  it('keeps a typical battery reading short enough to be useful', () => {
    const pattern = compile({ type: 'battery', value: 73 }, { timing: makeTiming({ unit: 150 }) });
    expect(pattern.durationMs).toBeLessThan(6000);
  });

  it('repeats the frame when asked', () => {
    const once = compile({ type: 'battery', value: 42 }, { timing: makeTiming({ repeat: 1 }) });
    const twice = compile({ type: 'battery', value: 42 }, { timing: makeTiming({ repeat: 2 }) });
    expect(twice.segments.length).toBe(once.segments.length * 2 + 1);
  });

  it('throws on an invalid message instead of playing something', () => {
    expect(() => compile({ type: 'battery', value: 999 })).toThrow(HapticError);
  });
});

describe('decoder', () => {
  const messages = allMessages();
  const sample = messages.filter((_, i) => i % 7 === 0);

  it('decodes every message at the default tempo, with known timing', () => {
    for (const m of messages) {
      const pattern = compile(m);
      const result = decodeSegments(pattern.segments, { timing: pattern.timing });
      expect(result.message).toEqual(m);
    }
  });

  it('decodes every message blind, with no timing information', () => {
    for (const m of messages) {
      const { timings, amplitudes } = toWaveform(compile(m));
      expect(decodeWaveform(timings, amplitudes).message).toEqual(m);
    }
  });

  it('decodes across tempos, ratios, grouping, repeats and devices', () => {
    const devices = [DEFAULT_DEVICE, AMPLITUDE_DEVICE];
    for (const device of devices) {
      for (const unit of [80, 120, 150, 190, 260]) {
        for (const longRatio of [2, 3, 4]) {
          for (const group of [false, true]) {
            for (const repeat of [1, 2, 3]) {
              const timing = makeTiming({ unit, longRatio, group, repeat }, device);
              for (const m of sample.filter((_, i) => i % 9 === 0)) {
                const pattern = compile(m, { timing, device });
                const known = decodeSegments(pattern.segments, { timing });
                const blind = decodeSegments(pattern.segments);
                expect(known.message).toEqual(m);
                expect(blind.message).toEqual(m);
                expect(known.repeats).toBe(repeat);
                expect(blind.repeats).toBe(repeat);
              }
            }
          }
        }
      }
    }
  });

  it('survives 15% timing jitter, as a real motor or a real hand would add', () => {
    const random = mulberry32(42);
    for (const group of [false, true]) {
      const timing = makeTiming({ unit: 150, group });
      for (const m of sample) {
        const pattern = compile(m, { timing });
        const noisy = pattern.segments.map((s) => ({ on: s.on, ms: s.ms * (1 + (random() - 0.5) * 0.3) }));
        expect(decodeSegments(noisy, { timing }).message).toEqual(m);
      }
    }
  });

  it('decodes the baseline counting code too', () => {
    for (let v = 0; v <= 99; v++) {
      const m: Message = { type: 'battery', value: v, urgency: 'low', detail: 'exact' };
      const pattern = compile(m, { codebook: 'count' });
      expect(decodeSegments(pattern.segments, { timing: pattern.timing, codebook: 'count' }).message).toEqual(m);
    }
  });

  it('ignores leading and trailing silence and split segments', () => {
    const pattern = compile({ type: 'battery', value: 60 });
    const padded = [{ on: false, ms: 900 }, ...pattern.segments.flatMap((s) => [
      { on: s.on, ms: s.ms / 2 },
      { on: s.on, ms: s.ms / 2 },
    ]), { on: false, ms: 900 }];
    expect(decodeSegments(padded).message).toMatchObject({ type: 'battery', value: 60 });
  });

  it('rejects damaged or meaningless patterns instead of guessing', () => {
    expect(() => decodeSegments([])).toThrow(HapticError);
    expect(() => decodeSegments([{ on: true, ms: 100 }])).toThrow(HapticError);
    expect(() => decodeSegments([{ on: false, ms: 500 }])).toThrow(HapticError);
    expect(() => decodeWaveform([100, 100], [255])).toThrow(HapticError);
    // A repeated frame whose second copy lost a pulse.
    const pattern = compile({ type: 'battery', value: 42 }, { timing: makeTiming({ repeat: 2 }) });
    const damaged = pattern.segments.slice(0, -2);
    expect(() => decodeSegments(damaged, { timing: pattern.timing })).toThrow(HapticError);
  });

  it('never returns a message for random noise without it being a valid frame', () => {
    const random = mulberry32(7);
    let decoded = 0;
    for (let trial = 0; trial < 500; trial++) {
      const n = 3 + Math.floor(random() * 30);
      const noise = Array.from({ length: n }, (_, i) => ({ on: i % 2 === 0, ms: 40 + random() * 900 }));
      try {
        const result = decodeSegments(noise);
        // Whatever it found must be a real frame: re-encoding gives the same glyphs.
        expect(toFrame(result.message).slots.map((s) => s.glyph)).toEqual(result.glyphs);
        decoded++;
      } catch (error) {
        expect(error).toBeInstanceOf(HapticError);
      }
    }
    expect(decoded).toBeLessThan(500);
  });
});

describe('ambiguity check', () => {
  it('accepts the Sparsh codebook at every tempo, ratio and grouping', () => {
    for (const device of [DEFAULT_DEVICE, AMPLITUDE_DEVICE]) {
      for (const unit of [80, 120, 140, 160, 180, 200, 220, 240, 260]) {
        for (const group of [false, true]) {
          for (const longRatio of [2, 3, 3.5, 4]) {
            const timing = makeTiming({ unit, group, longRatio }, device);
            const report = checkCodebook('bar5', timing, device);
            expect(report.issues, `unit ${unit} group ${group} ratio ${longRatio}`).toEqual([]);
            expect(report.ok).toBe(true);
            expect(report.longestRun).toBeLessThanOrEqual(MAX_RUN);
          }
        }
      }
    }
  });

  it('refuses the naive counting codebook: it makes the user count past four', () => {
    const report = checkCodebook('count', makeTiming({ unit: 150 }), DEFAULT_DEVICE);
    expect(report.ok).toBe(false);
    const flagged = report.issues.filter((i) => i.kind === 'run' && i.slot === 'digit').map((i) => i.a);
    expect(flagged).toEqual(['0', '5', '6', '7', '8', '9']);
    expect(report.longestRun).toBe(12);
  });

  it('measures the longest run of equal pulses', () => {
    expect(longestRun('')).toBe(0);
    expect(longestRun('S')).toBe(1);
    expect(longestRun('LSSSS')).toBe(4);
    expect(longestRun('SSLLLSS')).toBe(3);
  });

  it('flags identical glyphs in a custom codebook', () => {
    const report = checkCodebook('bar5', makeTiming(), DEFAULT_DEVICE, {
      reply: { yes: 'SS', ok: 'SS', no: 'LL' },
    });
    expect(report.ok).toBe(false);
    expect(report.issues[0]!.message).toMatch(/same pattern/);
  });

  it('flags timing the motor cannot render', () => {
    const slow: DeviceProfile = { ...DEFAULT_DEVICE, minPulseMs: 200, minGapMs: 250 };
    const timing = makeTiming({ unit: 120 }, DEFAULT_DEVICE); // built for a faster motor
    const report = checkCodebook('bar5', timing, slow);
    expect(report.issues.filter((i) => i.kind === 'timing').length).toBe(2);
    // Pairs that differ by a single short pulse are now below what this motor can render.
    expect(report.issues.some((i) => i.kind === 'pair')).toBe(true);
  });

  it('reports the closest pair so the app can show where the margin is thinnest', () => {
    const report = checkCodebook('bar5', makeTiming({ unit: 150 }), DEFAULT_DEVICE);
    expect(report.weakest).not.toBeNull();
    expect(report.weakest!.distance).toBeGreaterThan(0);
    expect(report.pairsChecked).toBeGreaterThan(100);
  });

  it('measures distance symmetrically and as zero for identical glyphs', () => {
    const timing = makeTiming();
    expect(glyphDistance('LS', 'LS', timing).distance).toBe(0);
    expect(glyphDistance('LS', 'SL', timing).distance).toBeCloseTo(glyphDistance('SL', 'LS', timing).distance);
    expect(glyphDistance('S', 'LL', timing).distance).toBeGreaterThan(glyphDistance('SSS', 'SSSS', timing).distance);
  });
});
